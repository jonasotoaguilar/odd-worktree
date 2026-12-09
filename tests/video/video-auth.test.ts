'use strict';
// T11 (S11 — video-generation): the six auth-only providers and the credential access T2–T4 use.
//
// Contract under test:
// - SIX providers this package registers through Pi, ids `video-pexels`, `video-pixabay`,
//   `video-freesound`, `video-azure`, `video-elevenlabs` and `video-google`, displayed as `Pexels
//   (stock video)`
//   and its five siblings. Each is an API-KEY login in Pi's OWN `/login` menu: `auth.apiKey` with
//   a `login` that prompts for one secret and a `resolve` that projects the stored key, `models: []`
//   and an `api` implementation. No OAuth, no chat model, no command of this package.
// - The provider is built through an INJECTABLE factory (`options.createProvider`), because
//   `@earendil-works/pi-ai/compat`'s `createProvider` cannot be required in this environment; the
//   default is a structurally complete provider object, so a host without that module still gets one.
// - `registerVideoAuth(pi, options)` returns false and never throws when the host has no
//   `registerProvider`, or refuses an id, and it never overwrites an id another extension registered:
//   the absence lookup is the registry it is handed (a real `ctx.modelRegistry` in the extension),
//   and a lookup that cannot establish absence skips that id rather than guess.
// - `serviceStatus(registry, service)` answers `ready` or `no key` from
//   `getProviderAuthStatus(id)` only: no credential is resolved, no network, no write.
// - `serviceKey(registry, service)` is the ONE resolution, and only on invocation: it asks the
//   registry for that service's own provider id, accepts only a stored API-key credential (never an
//   OAuth one, never an environment variable, never another provider's) and answers the key or null.
// - Nothing is logged, and a key never appears in a thrown error or a returned sentence.
//
// Nothing here reaches the network, a real host or a real credential: the registry, the extension
// API and the provider factory are fakes, and the key is a `synthetic-…` marker.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  API_KEY_SOURCE,
  MESSAGES,
  SERVICES,
  SERVICE_ORDER,
  VideoAuthError,
  createVideoAuthProvider,
  registerVideoAuth,
  serviceKey,
  serviceStatus,
} = require('../../lib/video-generation/auth.ts');

const KEY = 'synthetic-video-service-key-not-a-real-credential';
const AZURE_PROMPT = 'Region and key as <region>:<key>, for example westeurope:xxxxxxxx';
const AZURE_CREDENTIAL = `westeurope:${KEY}`;

const EXPECTED = Object.freeze([
  Object.freeze({ service: 'pexels', id: 'video-pexels', name: 'Pexels (stock video)' }),
  Object.freeze({ service: 'pixabay', id: 'video-pixabay', name: 'Pixabay (stock video)' }),
  Object.freeze({ service: 'freesound', id: 'video-freesound', name: 'Freesound (royalty-free music)' }),
  Object.freeze({ service: 'azure', id: 'video-azure', name: 'Azure (text to speech)' }),
  Object.freeze({ service: 'elevenlabs', id: 'video-elevenlabs', name: 'ElevenLabs (text to speech)' }),
  Object.freeze({ service: 'google', id: 'video-google', name: 'Google (text to speech)' }),
]);

// A host that records every provider it is handed, and can refuse an id.
function fakePi(refuse: any = () => false) {
  const registered = [];
  return {
    registered,
    pi: {
      registerProvider(provider) {
        if (refuse(provider.id)) throw new Error('the host refused this provider');
        registered.push(provider);
      },
    },
  };
}

// Pi's model registry, faked per provider id. `answers[id]` is
// `{ credential, source, answerThrows, status, statusThrows }`; every id it is asked about is
// recorded IN ORDER, so a test can prove which provider was read and when.
function fakeRegistry(answers = {}) {
  const asked = [];
  const statusAsked = [];
  return {
    asked,
    statusAsked,
    getProviderAuth(id) {
      asked.push(id);
      const answer = answers[id];
      if (answer && answer.answerThrows !== undefined) return Promise.reject(answer.answerThrows);
      if (!answer || answer.credential === undefined) return Promise.resolve(undefined);
      return Promise.resolve({ auth: { apiKey: answer.credential }, source: answer.source });
    },
    getProviderAuthStatus(id) {
      statusAsked.push(id);
      const answer = answers[id];
      if (answer && answer.statusThrows !== undefined) throw answer.statusThrows;
      if (!answer) return { configured: false, source: 'stored' };
      if (answer.status !== undefined) return answer.status;
      // A stored credential IS a configured login: that is what Pi reports for one.
      return { configured: answer.credential !== undefined && answer.credential !== null, source: answer.source };
    },
  };
}

// A console that records instead of printing: a module that logs a key leaks it to a terminal.
function quietConsole() {
  const calls = [];
  const names = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
  const originals = new Map();
  for (const name of names) {
    originals.set(name, console[name]);
    console[name] = (...args) => calls.push({ name, args });
  }
  return {
    calls,
    restore() {
      for (const [name, original] of originals) console[name] = original;
    },
  };
}

describe('the six auth-only providers', () => {
  test('are registered in the fixed order, each an API-key login in Pi\'s own /login menu', () => {
    const { pi, registered } = fakePi();

    assert.equal(registerVideoAuth(pi), true, 'a host that accepts all six reports success');
    assert.deepEqual(registered.map((provider) => provider.id), EXPECTED.map((entry) => entry.id));
    assert.deepEqual(registered.map((provider) => provider.name), EXPECTED.map((entry) => entry.name));
    assert.deepEqual(SERVICE_ORDER, EXPECTED.map((entry) => entry.service), 'the public order is the closed catalog');

    for (const provider of registered) {
      assert.equal(Array.isArray(provider.models), true, 'an auth-only provider declares its models');
      assert.deepEqual(provider.models, []);
      assert.deepEqual(provider.getModels(), []);
      assert.equal(typeof provider.api, 'object', 'and an api implementation');
      assert.equal(typeof provider.api.stream, 'function');
      assert.equal(typeof provider.api.streamSimple, 'function');

      const auth = provider.auth;
      assert.deepEqual(Object.keys(auth), ['apiKey'], 'API-key auth and nothing else: no OAuth entry');
      const apiKey = auth.apiKey;
      assert.equal(typeof apiKey.name, 'string');
      assert.equal(apiKey.name.length > 0, true);
      assert.equal(apiKey.name.includes(KEY), false, 'the login label is never a key');
      assert.equal(typeof apiKey.login, 'function');
      assert.equal(typeof apiKey.resolve, 'function');
    }
  });

  test('the catalog names each service by its provider id and display name', () => {
    for (const entry of EXPECTED) {
      assert.equal(SERVICES[entry.service].id, entry.id);
      assert.equal(SERVICES[entry.service].name, entry.name);
      assert.equal(SERVICES[entry.service].keyName.includes(KEY), false);
      assert.equal(typeof SERVICES[entry.service].keyName, 'string');
    }
    assert.deepEqual(Object.keys(SERVICES).sort(), EXPECTED.map((entry) => entry.service).sort(),
      'exactly six services, and no seventh');
  });

  test('the login prompts for one secret and returns an api_key credential', async () => {
    const prompts = [];
    const interaction = {
      async prompt(request) {
        prompts.push(request);
        return `${KEY}\n`;
      },
    };

    const provider = createVideoAuthProvider('pexels', { createProvider: (config) => config });
    const credential = await provider.auth.apiKey.login(interaction);

    assert.deepEqual(prompts, [{ type: 'secret', message: 'API key' }], 'one masked prompt and nothing else');
    assert.deepEqual(credential, { type: 'api_key', key: KEY }, 'the pasted key, trimmed, as an api_key credential');
  });

  test('the five single-key providers keep the plain API key prompt', async () => {
    for (const service of ['pexels', 'pixabay', 'freesound', 'elevenlabs', 'google']) {
      const prompts = [];
      const provider = createVideoAuthProvider(service, { createProvider: (config) => config });
      const credential = await provider.auth.apiKey.login({
        async prompt(request) {
          prompts.push(request);
          return `${KEY}\n`;
        },
      });
      assert.deepEqual(prompts, [{ type: 'secret', message: 'API key' }], `${service} asks for exactly one API key`);
      assert.deepEqual(credential, { type: 'api_key', key: KEY }, 'and stores it unchanged');
    }
  });

  test('the Azure login asks for the region and the key as ONE <region>:<key> secret', async () => {
    const prompts = [];
    const provider = createVideoAuthProvider('azure', { createProvider: (config) => config });

    const credential = await provider.auth.apiKey.login({
      async prompt(request) {
        prompts.push(request);
        return ` ${AZURE_CREDENTIAL}\n`;
      },
    });

    assert.deepEqual(prompts, [{ type: 'secret', message: AZURE_PROMPT }], 'one masked prompt, naming the form');
    assert.equal(AZURE_PROMPT, 'Region and key as <region>:<key>, for example westeurope:xxxxxxxx');
    assert.equal(AZURE_PROMPT.includes(KEY), false, 'the prompt names the form and carries no key');
    assert.deepEqual(credential, { type: 'api_key', key: AZURE_CREDENTIAL },
      'the credential is the FULL <region>:<key> string, trimmed as one value');
    assert.deepEqual(await provider.auth.apiKey.resolve({ credential }),
      { auth: { apiKey: AZURE_CREDENTIAL }, source: API_KEY_SOURCE },
      'and the resolution projects that same full string, never just the key part');
  });

  test('the Azure login refuses a value that is not <region>:<key> with ONE new fixed sentence', async () => {
    const provider = createVideoAuthProvider('azure', { createProvider: (config) => config });

    // A value this module refuses is never repeated: these carry the synthetic key, so a sentence
    // that echoed any of them would fail the marker assertions below.
    const carryingTheSecret = [
      `WestEurope:${KEY}`,
      `:${KEY}`,
      `west europe:${KEY}`,
      `west_europe:${KEY}`,
      KEY,
    ];
    for (const answer of carryingTheSecret) {
      await assert.rejects(provider.auth.apiKey.login({ prompt: async () => answer }), (error) => {
        assert.ok(error instanceof VideoAuthError);
        assert.equal(error.code, 'key_format');
        assert.equal(error.message, MESSAGES.key_format, 'one fixed sentence, one code');
        assert.equal(error.message.includes(AZURE_PROMPT), false, 'and it is its own sentence, not the prompt');
        assert.equal(error.message.includes('<region>:<key>'), true, 'it names the form');
        assert.equal(error.message.includes(KEY), false, 'the refused value is never echoed');
        return true;
      });
    }

    // A lowercase region with an empty key part, and a bare region, are refused too. Their text is
    // contained in the fixed sentence's own example, so only the code and the sentence are pinned.
    for (const answer of ['westeurope', 'westeurope:', 'westeurope:   ']) {
      await assert.rejects(provider.auth.apiKey.login({ prompt: async () => answer }), (error) => {
        assert.equal(error.code, 'key_format');
        assert.equal(error.message, MESSAGES.key_format);
        return true;
      });
    }

    // Blank input is still the blank refusal, with its own code and sentence.
    for (const answer of ['', '   ', '\n', undefined, null, 42, {}]) {
      await assert.rejects(provider.auth.apiKey.login({ prompt: async () => answer }), (error) => {
        assert.equal(error.code, 'key_missing', 'blank input stays key_missing');
        assert.equal(error.message, MESSAGES.key_missing);
        assert.equal(error.message.includes(KEY), false);
        return true;
      });
    }
  });

  test('refuses a blank answer with a fixed sentence and stores nothing', async () => {
    const provider = createVideoAuthProvider('pexels', { createProvider: (config) => config });
    for (const answer of ['', '   ', '\n', undefined, null, 42]) {
      await assert.rejects(provider.auth.apiKey.login({ prompt: async () => answer }), (error) => {
        assert.ok(error instanceof VideoAuthError);
        assert.equal(error.code, 'key_missing');
        assert.equal(error.message, MESSAGES.key_missing);
        assert.equal(error.message.includes(KEY), false);
        return true;
      });
    }
  });

  test('a prompt that fails while carrying a key never echoes that key', async () => {
    const provider = createVideoAuthProvider('pexels', { createProvider: (config) => config });
    const failing = {
      prompt() {
        throw new Error(`the terminal could not read ${KEY}`);
      },
    };
    await assert.rejects(provider.auth.apiKey.login(failing), (error) => {
      assert.equal(error.code, 'login_failed');
      assert.equal(error.message, MESSAGES.login_failed);
      assert.equal(error.message.includes(KEY), false, 'the prompt failure text is dropped, not repeated');
      return true;
    });
  });

  test('resolve projects the stored key as request auth and refuses an absent one', async () => {
    const resolve = createVideoAuthProvider('azure', { createProvider: (config) => config })
      .auth.apiKey.resolve;

    assert.deepEqual(
      await resolve({ credential: { type: 'api_key', key: `${KEY} ` } }),
      { auth: { apiKey: KEY }, source: API_KEY_SOURCE },
      'the one request-auth shape, under this module\'s own source name',
    );

    const hostile = [
      undefined,
      null,
      {},
      { credential: undefined },
      { credential: {} },
      { credential: { key: '' } },
      { credential: { key: '   ' } },
      { credential: { key: 42 } },
      { credential: { get key() { throw new Error('inner detail'); } } },
      { get credential() { throw new Error('inner detail'); } },
    ];
    for (const stored of hostile) {
      assert.equal(await resolve(stored), undefined, 'an absent or unreadable credential is not an error');
    }
    assert.equal(await resolve(null), undefined, 'a resolve call with nothing at all is tolerated');
  });

  test('is a complete provider even when no compat factory can be required', () => {
    // The default factory tries `@earendil-works/pi-ai/compat`; this environment cannot require
    // `./compat`, so what is pinned here is that the fallback is still a Provider-shaped object.
    for (const entry of EXPECTED) {
      const provider = createVideoAuthProvider(entry.service);
      assert.equal(provider.id, entry.id);
      assert.equal(provider.name, entry.name);
      assert.deepEqual(provider.getModels(), []);
      assert.equal(typeof provider.auth.apiKey.login, 'function');
      assert.equal(typeof provider.auth.apiKey.resolve, 'function');
      assert.equal(typeof provider.api.streamSimple, 'function');
    }
  });

  test('the provider is built through the injected factory', () => {
    const configs = [];
    const built = [];
    const createProvider = (config) => {
      configs.push(config);
      const provider = { ...config, marker: 'from-the-factory' };
      built.push(provider);
      return provider;
    };
    const { pi, registered } = fakePi();

    assert.equal(registerVideoAuth(pi, { createProvider }), true);
    assert.deepEqual(registered, built, 'exactly what the factory returned is what the host was handed');
    assert.deepEqual(configs.map((config) => config.id), EXPECTED.map((entry) => entry.id));
    for (const config of configs) {
      assert.equal(config.marker, undefined, 'the factory is handed the plain provider definition');
      assert.equal(typeof config.auth.apiKey.login, 'function');
    }
  });

  test('refuses chat traffic instead of serving it with a stored key', () => {
    const provider = createVideoAuthProvider('elevenlabs');
    for (const channel of ['stream', 'streamSimple']) {
      assert.throws(() => provider.api[channel]({}, {}), (error) => {
        assert.equal(error.code, 'unsupported');
        assert.equal(error.message, MESSAGES.unsupported);
        assert.equal(error.message.includes(KEY), false);
        return true;
      });
    }
  });
});

describe('registration', () => {
  test('needs a host that can register a provider, and never throws without one', () => {
    for (const api of [undefined, null, {}, { registerProvider: 'not a function' }]) {
      assert.equal(registerVideoAuth(api), false, 'no registration, and no throwing host');
    }
  });

  test('never overwrites an id another extension registered', () => {
    const { pi, registered } = fakePi();
    const existing = { id: 'video-pexels', name: 'someone else\'s provider' };
    const asked = [];
    const registry = {
      getProvider(id) {
        asked.push(id);
        return id === 'video-pexels' ? existing : undefined;
      },
    };

    assert.equal(registerVideoAuth(pi, { registry }), true, 'every id is served, five of them by this package');
    assert.deepEqual(asked, EXPECTED.map((entry) => entry.id));
    assert.deepEqual(registered.map((provider) => provider.id),
      ['video-pixabay', 'video-freesound', 'video-azure', 'video-elevenlabs', 'video-google'],
      'the id that is already served is left exactly as it is');
  });

  test('a lookup that cannot establish absence skips that id rather than guess', () => {
    const { pi, registered } = fakePi();
    const registry = {
      getProvider(id) {
        if (id === 'video-freesound') throw new Error('the registry could not answer');
        return null;
      },
    };

    assert.equal(registerVideoAuth(pi, { registry }), true);
    assert.deepEqual(registered.map((provider) => provider.id),
      ['video-pexels', 'video-pixabay', 'video-azure', 'video-elevenlabs', 'video-google']);
  });

  test('reports false when the host refuses one id and keeps the other five', () => {
    const { pi, registered } = fakePi((id) => id === 'video-azure');

    assert.equal(registerVideoAuth(pi), false, 'a refused id is reported, not thrown');
    assert.deepEqual(registered.map((provider) => provider.id),
      ['video-pexels', 'video-pixabay', 'video-freesound', 'video-elevenlabs', 'video-google']);
  });

  test('a factory that fails is reported and never leaves a hole in the ids', () => {
    const { pi, registered } = fakePi();
    const createProvider = (config) => {
      if (config.id === 'video-azure') throw new Error('the host factory refused this id');
      return config;
    };

    assert.equal(registerVideoAuth(pi, { createProvider }), false);
    assert.deepEqual(registered.map((provider) => provider.id),
      ['video-pexels', 'video-pixabay', 'video-freesound', 'video-elevenlabs', 'video-google']);
  });

  test('never resolves a credential while registering', () => {
    const registry = fakeRegistry();
    const { pi } = fakePi();

    assert.equal(registerVideoAuth(pi, { registry }), true);
    assert.deepEqual(registry.asked, [], 'getProviderAuth is never called by registration');
    assert.deepEqual(registry.statusAsked, [], 'and no status is read either');
  });
});

describe('readiness', () => {
  test('is ready only when its own id holds a stored API key', () => {
    const ready = fakeRegistry({ 'video-pexels': { credential: KEY, source: 'stored' } });
    assert.equal(serviceStatus(ready, 'pexels'), 'ready');

    const oauth = fakeRegistry({ 'video-azure': { credential: KEY, source: 'OAuth' } });
    assert.equal(serviceStatus(oauth, 'azure'), 'no key', 'an OAuth login is not an API key');

    const fromEnv = fakeRegistry({ 'video-elevenlabs': { credential: KEY, source: 'env' } });
    assert.equal(serviceStatus(fromEnv, 'elevenlabs'), 'no key', 'an environment variable is never a stored key');

    const unknownSource = fakeRegistry({ 'video-pixabay': { credential: KEY, source: 'some-other-login' } });
    assert.equal(serviceStatus(unknownSource, 'pixabay'), 'no key', 'a source this module cannot vouch for is not ready');

    const absent = fakeRegistry({ 'video-freesound': { status: { configured: false, source: 'stored' } } });
    assert.equal(serviceStatus(absent, 'freesound'), 'no key');
  });

  test('reads local state only: the credential is never resolved', () => {
    const registry = fakeRegistry({ 'video-pexels': { credential: KEY, source: 'stored' } });

    assert.equal(serviceStatus(registry, 'pexels'), 'ready');
    assert.deepEqual(registry.statusAsked, ['video-pexels'], 'one local status read, for that id only');
    assert.deepEqual(registry.asked, [], 'and no credential lookup, so no refresh and no network');
  });

  test('a host with no status reader, or one that throws, answers no key', () => {
    for (const registry of [undefined, null, {}, { getProviderAuthStatus: 'not a function' }, { getProviderAuthStatus() { return undefined; } }]) {
      assert.equal(serviceStatus(registry, 'pexels'), 'no key');
    }
    const throwing = fakeRegistry({ 'video-pexels': { statusThrows: new Error(`status failed for ${KEY}`) } });
    assert.equal(serviceStatus(throwing, 'pexels'), 'no key');
  });

  test('a service outside the six answers no key and reads nobody', () => {
    const registry = fakeRegistry();
    for (const service of ['openai', 'video-pexels', '', undefined, null, 42]) {
      assert.equal(serviceStatus(registry, service), 'no key');
    }
    assert.deepEqual(registry.statusAsked, []);
  });
});

describe('key resolution', () => {
  test('resolves the stored key only for its own provider id', async () => {
    const registry = fakeRegistry({
      'video-pexels': { credential: ` ${KEY} `, source: 'stored' },
      'video-pixabay': { credential: 'synthetic-pixabay-key', source: 'stored' },
    });

    assert.deepEqual(registry.asked, [], 'nothing is resolved before the call');
    assert.equal(await serviceKey(registry, 'pexels'), KEY, 'the key of ITS provider, trimmed');
    assert.deepEqual(registry.asked, ['video-pexels'], 'and no other provider was asked');
    assert.equal(await serviceKey(registry, 'pixabay'), 'synthetic-pixabay-key');
    assert.deepEqual(registry.asked, ['video-pexels', 'video-pixabay']);
  });

  test('accepts only a stored API-key credential', async () => {
    const oauth = fakeRegistry({ 'video-azure': { credential: KEY, source: 'OAuth' } });
    assert.equal(await serviceKey(oauth, 'azure'), null, 'an OAuth credential is not this module\'s key');

    const fromEnv = fakeRegistry({ 'video-elevenlabs': { credential: KEY, source: 'env' } });
    assert.equal(await serviceKey(fromEnv, 'elevenlabs'), null, 'never an environment variable');

    const unknownSource = fakeRegistry({ 'video-freesound': { credential: KEY, source: 'subscription' } });
    assert.equal(await serviceKey(unknownSource, 'freesound'), null, 'nor a login this module cannot vouch for');

    for (const credential of ['', '   ', undefined, null, 42, { key: KEY }]) {
      const registry = fakeRegistry({ 'video-pexels': { credential, source: 'stored' } });
      assert.equal(await serviceKey(registry, 'pexels'), null, 'a blank or non-string answer is no key');
    }

    const ownSource = fakeRegistry({ 'video-pexels': { credential: KEY, source: API_KEY_SOURCE } });
    assert.equal(await serviceKey(ownSource, 'pexels'), KEY, 'the source this module\'s own resolve reports is accepted');
  });

  test('a failed or unreadable lookup answers null instead of throwing', async () => {
    const rejected = fakeRegistry({ 'video-pexels': { answerThrows: new Error(`Bearer ${KEY}`) } });
    assert.equal(await serviceKey(rejected, 'pexels'), null, 'a rejected lookup is no key');

    const throwing = {
      getProviderAuth() {
        throw new Error(`sync failure ${KEY}`);
      },
    };
    assert.equal(await serviceKey(throwing, 'pexels'), null, 'a synchronous throw is no key');

    const unreadable = {
      async getProviderAuth() {
        return { get auth() { throw new Error('inner detail'); }, source: 'stored' };
      },
    };
    assert.equal(await serviceKey(unreadable, 'pexels'), null, 'an unreadable answer is no key');

    for (const registry of [undefined, null, {}, { getProviderAuth: 'not a function' }]) {
      assert.equal(await serviceKey(registry, 'pexels'), null);
    }
  });

  test('a service outside the six resolves nothing and asks nobody', async () => {
    const registry = fakeRegistry({ 'video-pexels': { credential: KEY, source: 'stored' } });
    for (const service of ['openai', 'video-pexels', '', undefined, null, 42, 'pexels ']) {
      assert.equal(await serviceKey(registry, service), null);
    }
    assert.deepEqual(registry.asked, [], 'a name this module does not serve never reaches the registry');
  });

  test('never logs, and never puts a key in a sentence it throws or returns', async () => {
    const quiet = quietConsole();
    try {
      const { pi } = fakePi();
      const registry = fakeRegistry({
        'video-pexels': { credential: KEY, source: 'stored' },
        'video-azure': { answerThrows: new Error(`Bearer ${KEY}`) },
        'video-elevenlabs': { statusThrows: new Error(`status failed for ${KEY}`) },
      });

      assert.equal(registerVideoAuth(pi, { registry }), true);
      assert.equal(serviceStatus(registry, 'elevenlabs'), 'no key');
      assert.equal(await serviceKey(registry, 'pexels'), KEY, 'the key is returned to its caller, not printed');
      assert.equal(await serviceKey(registry, 'azure'), null);

      const provider = createVideoAuthProvider('pexels');
      await assert.rejects(provider.auth.apiKey.login({ prompt: async () => '' }));
      await assert.rejects(provider.auth.apiKey.login({ prompt() { throw new Error(`read failure ${KEY}`); } }));
      assert.throws(() => provider.api.streamSimple({}, {}));

      assert.deepEqual(quiet.calls, [], 'this module writes nothing to the console');
    } finally {
      quiet.restore();
    }
  });
});
