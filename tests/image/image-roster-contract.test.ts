'use strict';
// T11 (S8) independent-verification contract: the six checks that separate a local
// readiness surface from a credential resolver, and a byte-preserving settings splice
// from a JSON reserialization. Every credential and network seam is synthetic.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('../../lib/image-generation/providers/index.ts');
const settings = require('../../lib/image-generation/settings.ts');

const PI_KEY = 'pi-resolved-key-that-must-be-used';
const CALLER_KEY = 'caller-key-that-must-not-be-used';
const scratch = [];

function scratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-contract-'));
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

function response(body, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    body: { cancel() {} },
  };
}

function statusRegistry(statuses) {
  return {
    getProviderAuthStatus(provider) {
      return statuses[provider] ?? { configured: false };
    },
  };
}

test('1. readiness is local only, never resolves a key, and no unknown source is ready', () => {
  let resolutions = 0;
  const registry = {
    getProviderAuthStatus(provider) {
      if (provider === 'openai') return { configured: true, source: 'environment' };
      if (provider === 'google') return { configured: true, source: 'stored' };
      return { configured: true, source: 'models_json_key' };
    },
    getProviderAuth() {
      resolutions += 1;
      throw new Error('status must never resolve a credential');
    },
    getModelsOfType() {
      return [];
    },
  };

  const roster = providers.buildRoster({ registry });
  assert.deepEqual(roster.map((entry) => entry.status), ['ready', 'ready', 'ready']);
  assert.equal(resolutions, 0, 'getProviderAuth is not a status call');

  const unknownSource = providers.buildRoster({
    registry: statusRegistry({
      openai: { configured: true, source: 'mystery' },
      google: { configured: true, source: 'mystery' },
      openrouter: { configured: true, source: 'mystery' },
    }),
  });
  assert.deepEqual(unknownSource.map((entry) => entry.status), [
    'unconfigured',
    'unconfigured',
    'unconfigured',
  ]);

  const google = roster.find((entry) => entry.id === 'google');
  assert.equal(google.models.some((model) => /^imagen/i.test(model.id)), false);
  const openai = roster.find((entry) => entry.id === 'openai');
  assert.equal(openai.models.some((model) => model.id === 'dall-e-2'), false);
});

test('2. dispatch awaits Pi\'s key, sends no response_format, and refuses redirects', async () => {
  const seen = [];
  const registry = {
    getProviderAuthStatus(provider) {
      return { configured: true, source: provider === 'google' ? 'stored' : 'environment' };
    },
    async getProviderAuth() {
      return { source: 'OPENAI_API_KEY', auth: { apiKey: PI_KEY } };
    },
  };
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes('generativelanguage')) {
      return response({ generatedImages: [{ image: { imageBytes: 'Z29vZ2xl' } }] });
    }
    return response({ data: [{ b64_json: 'b3BlbmFp' }] });
  };

  await providers.generate('openai', {
    registry,
    apiKey: CALLER_KEY,
    params: { prompt: 'a fox' },
    fetchImpl,
  });
  await providers.generate('google', {
    registry,
    apiKey: CALLER_KEY,
    params: { prompt: 'a fox' },
    fetchImpl,
  });

  assert.equal(seen.length, 2);
  for (const call of seen) assert.equal(call.init.redirect, 'error');
  const openaiCall = seen.find((call) => call.url.includes('api.openai.com'));
  const googleCall = seen.find((call) => call.url.includes('generativelanguage'));
  assert.equal(openaiCall.init.headers.authorization, `Bearer ${PI_KEY}`);
  assert.equal(openaiCall.init.headers.authorization.includes(CALLER_KEY), false);
  assert.equal(googleCall.init.headers['x-goog-api-key'], PI_KEY);
  const openaiBody = JSON.parse(openaiCall.init.body);
  assert.equal(Object.prototype.hasOwnProperty.call(openaiBody, 'response_format'), false);
});

test('3. unsupported parameters and unknown models are refused before any registry access', async () => {
  let touched = 0;
  const forbidden = {
    getProviderAuthStatus() {
      touched += 1;
      throw new Error('registry status must not be read');
    },
    getProviderAuth() {
      touched += 1;
      throw new Error('registry auth must not be read');
    },
    getModelsOfType() {
      touched += 1;
      throw new Error('registry models must not be read');
    },
  };

  await assert.rejects(
    providers.generate('openai', { registry: forbidden, params: { prompt: 'a fox', aspectRatio: '16:9' } }),
    (error) => {
      assert.equal(error.code, 'unsupported_parameter');
      assert.match(error.message, /aspectRatio/);
      assert.match(error.message, /size/);
      assert.match(error.message, /quality/);
      return true;
    },
  );
  assert.equal(touched, 0);

  await assert.rejects(
    providers.generate('openai', { registry: forbidden, params: { prompt: 'a fox' }, model: 'dall-e-2' }),
    (error) => error.code === 'unknown_model',
  );
  assert.equal(touched, 0);

  const textOnly = {
    getProviderAuthStatus() {
      return { configured: true, source: 'environment' };
    },
    getModelsOfType() {
      return [{ provider: 'openrouter', id: 'text/only', input: ['text'] }];
    },
    generateImages() {
      throw new Error('must not generate');
    },
  };
  await assert.rejects(
    providers.generate('openrouter', {
      registry: textOnly,
      model: 'text/only',
      params: { prompt: 'a fox', images: [{ bytes: Buffer.from('reference') }] },
    }),
    (error) => error.code === 'unsupported_parameter' && /text prompts only/.test(error.message),
  );
});

test('4. an explicit n: 0 is refused, not coerced, and parameter refusal stays before the registry', async () => {
  let touched = 0;
  const registry = {
    getProviderAuthStatus() {
      touched += 1;
      return { configured: true, source: 'environment' };
    },
    getProviderAuth() {
      touched += 1;
      return { source: 'OPENAI_API_KEY', auth: { apiKey: PI_KEY } };
    },
  };
  let fetchCalls = 0;
  await assert.rejects(
    providers.generate('openai', {
      registry,
      params: { prompt: 'a fox', n: 0 },
      fetchImpl: () => {
        fetchCalls += 1;
        return response({ data: [] });
      },
    }),
    (error) => error.code === 'invalid_parameter' && /positive integer/.test(error.message),
  );
  assert.equal(touched, 0);
  assert.equal(fetchCalls, 0);

  for (const [key, value] of [['size', null], ['size', ''], ['outputFormat', null], ['background', '']]) {
    await assert.rejects(
      providers.generate('openai', { registry: forbiddenRegistry(), params: { prompt: 'a fox', [key]: value } }),
      (error) => error.code === 'invalid_parameter',
      `${key} must not be dropped or defaulted`,
    );
  }
});

function forbiddenRegistry() {
  return {
    getProviderAuthStatus() {
      throw new Error('must not be read');
    },
    getProviderAuth() {
      throw new Error('must not be read');
    },
  };
}

test('5. a null body and a null edit reference are one sanitized malformed_response', async () => {
  const registry = {
    getProviderAuthStatus() {
      return { configured: true, source: 'environment' };
    },
    async getProviderAuth() {
      return { source: 'OPENAI_API_KEY', auth: { apiKey: PI_KEY } };
    },
  };

  await assert.rejects(
    providers.generate('openai', {
      registry,
      params: { prompt: 'a fox' },
      fetchImpl: async () => response('null'),
    }),
    (error) => {
      assert.equal(error.code, 'malformed_response');
      assert.equal(error.message, 'The OpenAI image service answered with data this client does not accept.');
      assert.equal(error.message.includes(PI_KEY), false);
      assert.equal(String(error.stack).includes('TypeError'), false);
      return true;
    },
  );

  await assert.rejects(
    providers.generate('openai', {
      registry,
      params: { prompt: 'a fox', images: [null] },
      fetchImpl: async () => {
        throw new Error('the null reference must be refused before fetch');
      },
    }),
    (error) => {
      assert.equal(error.code, 'malformed_response');
      assert.equal(error.message, 'The image service answered with data this client does not accept.');
      return true;
    },
  );
});

test('6. settings writes splice only the model bytes, roll back on failure, and refuse a symlinked project path', () => {
  const root = scratchDir();
  const agent = path.join(root, 'agent');
  const project = path.join(root, 'project');
  fs.mkdirSync(agent, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const env = { PI_CODING_AGENT_DIR: agent };
  const file = path.join(agent, 'settings.json');
  const before =
    '{\r\n'
    + '\t"theme": "dark",\r\n'
    + '\t"ratio": 1.0,\r\n'
    + '\t"escaped": "a\\u0020b",\r\n'
    + '\t"imageGeneration": {\r\n'
    + '\t\t"model": "old-model",\r\n'
    + '\t\t"saveDir": "C:\\\\images"\r\n'
    + '\t}\r\n'
    + '}\r\n';
  fs.writeFileSync(file, before, 'utf8');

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
      value: 'new-model',
      env,
      fs: failingFs,
    }),
    (error) => error.code === 'write_failed' && error.message !== 'injected rename failure',
  );
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a failed write restores every byte');
  assert.deepEqual(fs.readdirSync(agent).filter((name) => name.endsWith('.tmp')), []);

  settings.writeImageSetting({ document: 'global', key: 'model', value: 'new-model', env });
  assert.equal(fs.readFileSync(file, 'utf8'), before.replace('"old-model"', '"new-model"'));

  const outside = scratchDir();
  const projectRoot = path.join(root, 'symlinked-project');
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.symlinkSync(outside, path.join(projectRoot, '.pi'), 'dir');
  assert.throws(
    () => settings.writeImageSetting({
      document: 'project',
      key: 'model',
      value: 'new-model',
      ctx: { cwd: projectRoot, isProjectTrusted: () => true },
      env,
    }),
    (error) => error.code === 'symlink_refused' && /outside the project/.test(error.message),
  );
  assert.equal(fs.existsSync(path.join(outside, 'settings.json')), false);
});

for (const model of [null, '']) {
  test(`S8: an explicit model of ${JSON.stringify(model)} is not defaulted`, async () => {
    const calls = [];
    const registry = {
      getProviderAuthStatus() {
        calls.push('status');
        return { configured: true, source: 'environment' };
      },
      async getProviderAuth() {
        calls.push('auth');
        return { source: 'OPENAI_API_KEY', auth: { apiKey: PI_KEY } };
      },
    };
    await assert.rejects(providers.generate('openai', {
      registry,
      model,
      params: { prompt: 'draw a fox' },
      fetchImpl: async () => {
        calls.push('fetch');
        return response({ data: [{ b64_json: 'aW1hZ2U=' }] });
      },
    }), { code: 'invalid_parameter' });
    assert.deepEqual(calls, []);
  });
}

test('S8: a hosted capability refusal reads the catalog but not auth status', async () => {
  const calls = [];
  const registry = {
    getModelsOfType() {
      calls.push('catalog');
      return [{ provider: 'openrouter', id: 'text/only', input: ['text'] }];
    },
    getProviderAuthStatus() {
      calls.push('status');
      return { configured: true, source: 'environment' };
    },
    generateImages() {
      calls.push('generate');
      throw new Error('must not generate');
    },
  };
  await assert.rejects(providers.generate('openrouter', {
    registry,
    model: 'text/only',
    params: { prompt: 'draw a fox', images: [{ bytes: Buffer.from('ref') }] },
  }), {
    code: 'unsupported_parameter',
    message: 'The openrouter model `text/only` accepts text prompts only; it cannot honour image references. The request was not sent.',
  });
  assert.deepEqual(calls, ['catalog']);
});
