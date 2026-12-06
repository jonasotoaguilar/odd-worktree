'use strict';
// image-generation T26 (S15, S16, S18): ONE selected image provider, and the resolution that keeps it.
//
// Everything here is read at the public boundary the two callers use: `lib/image-generation/selection.js`
// for the rule itself and `settings.js` for the stored shape and its migration. The readiness values
// are synthetic and the Pi registry is faked at the one boundary the resolver may read
// (`getProviderAuthStatus`), so nothing here reaches a credential file, a provider or the network.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const selection = require('../lib/image-generation/selection.js');
const settings = require('../lib/image-generation/settings.js');
const providers = require('../lib/image-generation/providers/index.js');
const catalog = require('../lib/image-generation/local/catalog.js');

const scratch = [];
function scratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-selection-'));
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

const ready = (id) => ({ id, ready: true });
const nothing = { binding: false, installed: [] };
const installed = (...ids) => ({ binding: true, installed: ids.map((id) => ({ id, label: id })) });

// --- the two scopes and the resolution rule (S31a) ----------------------------------------

const nothingStored = { storedProject: '', storedGlobal: '' };

test('the project provider wins over the global one while both are ready, and nothing is persisted', () => {
  assert.deepEqual(
    selection.resolveSelection({
      storedProject: 'google',
      storedGlobal: 'codex',
      externals: [ready('codex'), ready('google')],
      locals: nothing,
    }),
    { provider: 'google', scope: 'project', changed: false, writeTo: '' },
    'the project value decides, and carries the scope the header prints',
  );
});

test('a global value is kept only while the project holds none, and never taken over by a better-ranked provider', () => {
  assert.deepEqual(
    selection.resolveSelection({ storedProject: '', storedGlobal: 'google', externals: [ready('codex'), ready('google')], locals: nothing }),
    { provider: 'google', scope: 'global', changed: false, writeTo: '' },
  );
  const local = selection.resolveSelection({
    storedProject: '',
    storedGlobal: 'local:sd15',
    externals: [ready('codex')],
    locals: installed('sd15'),
  });
  assert.deepEqual(local, { provider: 'local:sd15', scope: 'global', changed: false, writeTo: '' },
    'an installed local model stored globally is kept too');
});

test('a project provider that stopped being ready falls back to the global one, and the project is what gets repaired', () => {
  assert.deepEqual(
    selection.resolveSelection({ storedProject: 'openai', storedGlobal: 'google', externals: [ready('codex'), ready('google')], locals: nothing }),
    { provider: 'google', scope: 'global', changed: true, writeTo: 'project' },
    'the dead project value is replaced in the project document, not the global one',
  );
  assert.deepEqual(
    selection.resolveSelection({ storedProject: 'local:sd15', storedGlobal: 'codex', externals: [ready('codex')], locals: { binding: false, installed: [{ id: 'sd15', label: 'Stable Diffusion 1.5' }] } }),
    { provider: 'codex', scope: 'global', changed: true, writeTo: 'project' },
    'a local model is only kept while the runtime binding is present',
  );
});

test('a dead global value with no project value is replaced in the global document', () => {
  assert.deepEqual(
    selection.resolveSelection({ storedProject: '', storedGlobal: 'openai', externals: [ready('codex')], locals: nothing }),
    { provider: 'codex', scope: 'resolved', changed: true, writeTo: 'global' },
  );
});

test('with neither stored value usable the resolver picks, in roster order, and repairs the dead scope', () => {
  assert.deepEqual(
    selection.resolveSelection({ ...nothingStored, externals: [ready('openrouter'), ready('google'), ready('codex')], locals: nothing }),
    { provider: 'codex', scope: 'resolved', changed: true, writeTo: 'global' },
    'nothing stored: the resolved choice goes to the global document',
  );
  assert.deepEqual(
    selection.resolveSelection({ storedProject: 'openai', storedGlobal: 'google', externals: [ready('openrouter')], locals: nothing }),
    { provider: 'openrouter', scope: 'resolved', changed: true, writeTo: 'project' },
    'both stored values are dead: the project held one, so the project is repaired',
  );
  assert.deepEqual(
    selection.resolveSelection({ ...nothingStored, externals: [], locals: installed('sd-turbo', 'sd15') }),
    { provider: 'local:sd-turbo', scope: 'resolved', changed: true, writeTo: 'global' },
    'catalog order, as the store lists them',
  );
  assert.deepEqual(
    selection.resolveSelection({ ...nothingStored, externals: [], locals: { binding: false, installed: [{ id: 'sd15', label: 'Stable Diffusion 1.5' }] } }),
    { provider: '', scope: 'none', changed: false, writeTo: '' },
    'an installed model the build cannot run is not a candidate',
  );
});

test('nothing ready resolves to nothing, and nothing is persisted', () => {
  const cases = [
    { storedProject: '', storedGlobal: '' },
    { storedProject: '', storedGlobal: 'openai' },
    { storedProject: 'openai', storedGlobal: '' },
    { storedProject: 'openai', storedGlobal: 'google' },
    { storedProject: 'local:sd15', storedGlobal: '' },
    { storedProject: 'not-a-provider', storedGlobal: 'not-a-provider' },
  ];
  for (const stored of cases) {
    assert.deepEqual(
      selection.resolveSelection({ ...stored, externals: [{ id: 'openai', ready: false }], locals: nothing }),
      { provider: '', scope: 'none', changed: false, writeTo: '' },
      JSON.stringify(stored),
    );
  }
});

test('the resolution reads no registry, no file and no clock', () => {
  // A garbage input is still a total answer: the resolver is pure over what it is handed.
  for (const input of [undefined, {}, { externals: 'nonsense', locals: 7 }, { storedProject: 42 }, { storedGlobal: 42 }]) {
    assert.deepEqual(
      selection.resolveSelection(input),
      { provider: '', scope: 'none', changed: false, writeTo: '' },
      JSON.stringify(input),
    );
  }
});

// --- the readiness read the resolution is fed with ----------------------------------------

test('external readiness is read locally, in roster order, with codex from the subscription login', () => {
  const asked = [];
  const registry = {
    getProviderAuthStatus(provider) {
      asked.push(provider);
      // S32: Pi's real shape. A stored credential says nothing about OAuth; `isUsingOAuth` does.
      if (provider === 'openai-codex') return { configured: true, source: 'stored' };
      if (provider === 'openai') return { configured: true, source: 'environment' };
      if (provider === 'google') return { configured: false, source: 'stored' };
      return { configured: true, source: 'mystery' };
    },
    isUsingOAuth: (model) => model.provider === 'openai-codex',
    getProviderAuth() {
      throw new Error('readiness must never resolve a credential');
    },
  };
  const list = selection.externalReadiness(registry);
  assert.deepEqual(list.map((entry) => entry.id), ['codex', 'openai', 'google', 'openrouter'], 'the roster order S15 names');
  assert.deepEqual(list.map((entry) => entry.ready), [true, true, false, false], 'ready only where Pi says so');
  assert.equal(asked.includes('openai-codex'), true, "codex's readiness is the account login's");
  assert.equal(asked.includes('openai'), true);
});

test('codex is ready when either of its two logins is configured', () => {
  // S14: the image login this package registers is preferred, and the account login Pi already holds
  // is its fallback, so a person who signed into either one has a usable provider.
  for (const login of ['codex-images', 'openai-codex']) {
    const registry = {
      getProviderAuthStatus: (id) => (id === login ? { configured: true, source: 'stored' } : {}),
      isUsingOAuth: (model) => model.provider === login,
    };
    assert.equal(selection.externalReadiness(registry)[0].ready, true, login);
    assert.equal(selection.externalReadiness(registry)[0].status, 'ready', login);
  }
  const both = {
    getProviderAuthStatus: (id) => (id === 'openai-codex' ? { configured: true, source: 'environment' } : {}),
    isUsingOAuth: () => false,
  };
  assert.equal(selection.externalReadiness(both)[0].status, 'no-login', 'an API key is never a subscription login');
  assert.equal(selection.externalReadiness(undefined)[0].status, 'unconfigured', 'and nothing at all is unconfigured');
});

test('a registry that is absent or throws is not ready, and never a failure', () => {
  for (const registry of [undefined, {}, { getProviderAuthStatus: () => { throw new Error('registry detail'); } }, { getProviderAuthStatus: () => null }]) {
    const list = selection.externalReadiness(registry);
    assert.deepEqual(list.map((entry) => entry.ready), [false, false, false, false], JSON.stringify(Object.keys(registry ?? {})));
  }
});

// --- S18: the `d` key's check --------------------------------------------------------------

test('canSelect accepts a connected provider and an installed local model', () => {
  const registry = { getProviderAuthStatus: (id) => (id === 'openai' ? { configured: true, source: 'environment' } : {}) };
  assert.deepEqual(selection.canSelect('openai', { registry }), { ok: true });
  assert.deepEqual(selection.canSelect('local:sd15', { locals: installed('sd15') }), { ok: true });
});

test('canSelect answers the one fixed sentence, with the provider label and nothing else', () => {
  const registry = {
    getProviderAuthStatus: (id) => (id === 'openai-codex' ? { configured: true, source: 'stored' } : { configured: false, source: 'stored' }),
    isUsingOAuth: (model) => model.provider === 'openai-codex',
  };
  const cases = [
    ['codex', {}, 'Codex (ChatGPT subscription) is not connected or installed, so it cannot be the image provider.'],
    ['openai', { registry }, 'OpenAI is not connected or installed, so it cannot be the image provider.'],
    ['google', { registry }, 'Google Gemini is not connected or installed, so it cannot be the image provider.'],
    ['openrouter', { registry }, 'OpenRouter is not connected or installed, so it cannot be the image provider.'],
  ];
  for (const [id, options, expected] of cases) {
    assert.deepEqual(selection.canSelect(id, options), { ok: false, message: expected }, id);
  }
  assert.deepEqual(selection.canSelect('codex', { registry }), { ok: true }, 'and the connected one is accepted');
});

test('a local entry is refused with "is not installed", naming the catalog label', () => {
  assert.deepEqual(
    selection.canSelect('local:sd15', { locals: nothing }),
    { ok: false, message: `${catalog.LOCAL_MODELS.find((entry) => entry.id === 'sd15').label} is not installed, so it cannot be the image provider.` },
  );
  assert.deepEqual(
    selection.canSelect('local:sd15', { locals: { binding: false, installed: [{ id: 'sd15', label: 'Stable Diffusion 1.5' }] } }),
    { ok: false, message: 'Stable Diffusion 1.5 is not installed, so it cannot be the image provider.' },
    'a model that is installed but unrunnable is not selectable',
  );
});

test('canSelect echoes nothing for an id it does not know', () => {
  for (const id of ['', 'anything', 'local:', null, 42, {}]) {
    const answer = selection.canSelect(id, {});
    assert.equal(answer.ok, false, JSON.stringify(id));
    assert.equal(answer.message, selection.MESSAGES.unknown, JSON.stringify(id));
  }
});

// --- the stored shape and its migration ---------------------------------------------------

test('the selected provider has its own key, and one model (and effort) is remembered per provider', () => {
  const block = { provider: 'google', openaiModel: 'gpt-image-1', googleModel: 'gemini-3-pro-image-preview', codexEffort: 'high' };
  assert.equal(settings.selectedProvider(block), 'google');
  assert.equal(settings.modelForProvider(block, 'openai'), 'gpt-image-1');
  assert.equal(settings.modelForProvider(block, 'google'), 'gemini-3-pro-image-preview');
  assert.equal(settings.modelForProvider(block, 'codex'), '', 'nothing stored for codex');
  assert.equal(settings.effortForProvider(block, 'codex'), 'high');
  assert.equal(settings.effortForProvider(block, 'google'), '');
  assert.equal(settings.modelKeyFor('openrouter'), 'openrouterModel');
  assert.equal(settings.effortKeyFor('openrouter'), 'openrouterEffort');
});

test('a stored provider is validated: the four external ids or local:<id>, and nothing else', () => {
  for (const value of ['codex', 'openai', 'google', 'openrouter', 'local:sd15', 'local:sd-turbo']) {
    assert.equal(settings.isValidValue('provider', value), true, value);
  }
  for (const value of ['local', 'local:', 'dall-e', 'openai:gpt-image-1', '', ' ', 42, null, {}]) {
    assert.equal(settings.isValidValue('provider', value), false, JSON.stringify(value));
  }
  assert.equal(settings.SETTING_KEYS.includes('provider'), true, 'and the key is part of the block');
});

test('an old provider-qualified `model` keeps working as that provider\'s model, and is never lost', () => {
  const block = { model: 'openai:gpt-image-1-mini', effort: 'low' };
  assert.equal(settings.selectedProvider(block), 'openai', 'the legacy spelling still selects its provider');
  assert.equal(settings.modelForProvider(block, 'openai'), 'gpt-image-1-mini', 'and is still that provider\'s model');
  assert.equal(settings.modelForProvider(block, 'google'), '', 'while no other provider inherits it');
  assert.equal(settings.effortForProvider(block, 'openai'), 'low', 'and its effort is remembered with it');

  // The document itself is never rewritten by a read: the legacy value is where its owner put it.
  const agentRoot = scratchDir();
  const file = path.join(agentRoot, 'settings.json');
  fs.writeFileSync(file, '{"imageGeneration":{"model":"codex:gpt-6.2-sol","effort":"high"}}\n');
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(settings.readImageSettings({ env: { PI_CODING_AGENT_DIR: agentRoot } }).model, 'codex:gpt-6.2-sol');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'reading a document never writes it');
});

test("a per-provider key wins over the legacy spelling, and an explicit provider wins over it too", () => {
  const both = { model: 'openai:gpt-image-1', openaiModel: 'gpt-image-1-mini', provider: 'google' };
  assert.equal(settings.selectedProvider(both), 'google', 'the explicit key decides');
  assert.equal(settings.modelForProvider(both, 'openai'), 'gpt-image-1-mini', 'the per-provider key decides');
  assert.equal(settings.effortForProvider({ model: 'codex:x', codexEffort: 'max' }, 'codex'), 'max');
});

test('a legacy `local:<id>` selection is read as the local provider it names, and never as a model', () => {
  const block = { model: 'local:sd15' };
  assert.equal(settings.selectedProvider(block), 'local:sd15');
  assert.equal(settings.modelForProvider(block, 'openai'), '');
});

test('a legacy spelling this build cannot attribute selects nothing', () => {
  for (const model of ['gpt-6.2-sol', 'nowhere:model', ':gpt-image-1', 'openai:', '', 42, null]) {
    assert.equal(settings.selectedProvider({ model }), '', JSON.stringify(model));
  }
});

test('choosing one provider\'s model never changes the selected provider or another provider\'s model', () => {
  // The shape the picker writes: one key at a time, under that provider's own names.
  const agentRoot = scratchDir();
  const env = { PI_CODING_AGENT_DIR: agentRoot };
  const target = { document: 'global', env };
  settings.writeImageSetting({ ...target, key: 'provider', value: 'google' });
  settings.writeImageSetting({ ...target, key: 'openaiModel', value: 'gpt-image-1' });
  settings.writeImageSetting({ ...target, key: 'codexModel', value: 'gpt-6.2-sol' });
  settings.writeImageSetting({ ...target, key: 'codexEffort', value: 'high' });
  const block = settings.readImageSettings({ env });
  assert.equal(settings.selectedProvider(block), 'google', 'the selected provider is untouched');
  assert.equal(settings.modelForProvider(block, 'openai'), 'gpt-image-1');
  assert.equal(settings.modelForProvider(block, 'codex'), 'gpt-6.2-sol');
  assert.equal(settings.effortForProvider(block, 'codex'), 'high');
});

// --- a level's validity and a model's document (S4, S7 — image-ux-fixes) --------------------

test('S4: a level is in effect only while the routed model reports it', () => {
  // The list is what Pi says about the model a provider routes to; `null` is a host that reports
  // nothing about it, and a host that reports nothing substantiates nothing.
  assert.equal(settings.effortInEffect({ codexEffort: 'medium' }, 'codex', ['low', 'medium', 'high']), 'medium');
  assert.equal(settings.effortInEffect({ codexEffort: 'medium' }, 'codex', ['low', 'high']), '',
    'a level the model does not report is not the level anything ran at');
  assert.equal(settings.effortInEffect({ codexEffort: 'medium' }, 'codex', []), '', 'a model that reports none has no level');
  assert.equal(settings.effortInEffect({ codexEffort: 'high' }, 'codex', null), '',
    'a host that reports nothing about the model does not confirm the stored level');
  assert.equal(settings.effortInEffect({}, 'codex', ['medium']), '', 'and no stored level is ever invented');
});

test('S7: modelSource names the document that supplies the model in effect', () => {
  const structured = { project: { codexModel: 'gpt-6.1-terra' }, global: { codexModel: 'gpt-6-sol' } };
  assert.deepEqual(settings.modelSource(structured, 'codex'), { model: 'gpt-6.1-terra', scope: 'project' });
  assert.deepEqual(settings.modelSource({ project: {}, global: structured.global }, 'codex'), { model: 'gpt-6-sol', scope: 'global' },
    'the project holds no model, so the global document supplies it');
  assert.deepEqual(settings.modelSource({ project: {}, global: { model: 'codex:gpt-6-astra' } }, 'codex'),
    { model: 'gpt-6-astra', scope: 'global' }, 'a legacy spelling is its own document\'s model');
  assert.deepEqual(settings.modelSource({ project: { model: 'codex:gpt-6-astra' }, global: {} }, 'codex'),
    { model: 'gpt-6-astra', scope: 'project' });
  assert.deepEqual(settings.modelSource(structured, 'openai'), { model: '', scope: '' }, 'another provider inherits nothing');
  assert.deepEqual(settings.modelSource({ project: {}, global: {} }, 'codex'), { model: '', scope: '' }, 'no document supplies it');
});

test('S4: a level is removed from the document without touching a neighbouring byte', () => {
  const agentRoot = scratchDir();
  const file = path.join(agentRoot, 'settings.json');
  fs.writeFileSync(file, '{\n  "theme": "dark",\n  "imageGeneration": {\r\n    "codexModel": "gpt-6.1-terra",\r\n    "codexEffort": "medium"\r\n  }\n}\n');
  const env = { PI_CODING_AGENT_DIR: agentRoot };
  assert.deepEqual(settings.removeImageSetting({ document: 'global', key: 'codexEffort', env }),
    { document: 'global', path: file, key: 'codexEffort', removed: true });
  assert.equal(fs.readFileSync(file, 'utf8'),
    '{\n  "theme": "dark",\n  "imageGeneration": {\r\n    "codexModel": "gpt-6.1-terra"\r\n  }\n}\n',
    'the key and the comma that joined it are gone, and every other byte is untouched');
  assert.deepEqual(settings.readImageSettings({ env }), { codexModel: 'gpt-6.1-terra' });

  // The same key again writes nothing: there is nothing left to remove.
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(settings.removeImageSetting({ document: 'global', key: 'codexEffort', env }).removed, false);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a document that does not hold the key is not rewritten');
});

// --- where a key came from, and where a replacement goes (S31a) ---------------------------

test('providerSources names the document each stored provider came from, and the merged read keeps its shape', () => {
  const root = scratchDir();
  const agent = path.join(root, 'agent');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.pi'), { recursive: true });
  fs.mkdirSync(agent, { recursive: true });
  fs.writeFileSync(path.join(agent, 'settings.json'), '{"imageGeneration":{"provider":"codex"}}\n');
  fs.writeFileSync(path.join(project, '.pi', 'settings.json'), '{"imageGeneration":{"provider":"google"}}\n');
  const env = { PI_CODING_AGENT_DIR: agent };
  const trusted = { cwd: project, isProjectTrusted: () => true };
  const untrusted = { cwd: project, isProjectTrusted: () => false };

  assert.deepEqual(settings.providerSources({ ctx: trusted, env }), { project: 'google', global: 'codex' },
    'each document answers for itself, project first in the picture but both reported');
  assert.deepEqual(settings.providerSources({ ctx: untrusted, env }), { project: '', global: 'codex' },
    'an untrusted project document is never read');
  assert.deepEqual(settings.readImageSettings({ ctx: trusted, env }), { provider: 'google' },
    'the merged read keeps the single-block shape its other callers use');

  fs.writeFileSync(path.join(project, '.pi', 'settings.json'), '{"imageGeneration":{"provider":7}}\n');
  assert.deepEqual(settings.providerSources({ ctx: trusted, env }), { project: '', global: 'codex' },
    'an invalid stored value is not a source');
  fs.writeFileSync(path.join(project, '.pi', 'settings.json'), '{not json\n');
  assert.deepEqual(settings.providerSources({ ctx: trusted, env }), { project: '', global: 'codex' },
    'and a document that cannot be read is total, never a throw');
});

test('a replacement is spliced into the document that held the dead value, and only there', () => {
  const root = scratchDir();
  const agent = path.join(root, 'agent');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.pi'), { recursive: true });
  fs.mkdirSync(agent, { recursive: true });
  fs.writeFileSync(path.join(agent, 'settings.json'), '{"imageGeneration":{"provider":"google","googleModel":"gemini-3-pro-image-preview"}}\n');
  fs.writeFileSync(path.join(project, '.pi', 'settings.json'), '{"imageGeneration":{"provider":"openai","openaiModel":"gpt-image-1"}}\n');
  const env = { PI_CODING_AGENT_DIR: agent };
  const ctx = { cwd: project, isProjectTrusted: () => true };
  const globalBefore = fs.readFileSync(path.join(agent, 'settings.json'), 'utf8');

  const sources = settings.providerSources({ ctx, env });
  const resolved = selection.resolveSelection({
    storedProject: sources.project,
    storedGlobal: sources.global,
    externals: [ready('codex'), ready('google')],
    locals: nothing,
  });
  assert.deepEqual(resolved, { provider: 'google', scope: 'global', changed: true, writeTo: 'project' });

  settings.writeImageSetting({ document: resolved.writeTo, key: 'provider', value: resolved.provider, ctx, env });
  assert.deepEqual(settings.providerSources({ ctx, env }), { project: 'google', global: 'google' });
  assert.equal(
    fs.readFileSync(path.join(agent, 'settings.json'), 'utf8'),
    globalBefore,
    'the global document is byte-identical: the dead value was the project\'s to repair',
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(project, '.pi', 'settings.json'), 'utf8')).imageGeneration,
    { provider: 'google', openaiModel: 'gpt-image-1' },
    'the project keeps everything else and only its provider changed',
  );

  // The repaired scope now wins, so a second call resolves the same provider and writes nothing.
  const again = selection.resolveSelection({
    storedProject: settings.providerSources({ ctx, env }).project,
    storedGlobal: settings.providerSources({ ctx, env }).global,
    externals: [ready('codex'), ready('google')],
    locals: nothing,
  });
  assert.deepEqual(again, { provider: 'google', scope: 'project', changed: false, writeTo: '' });
});

// --- what the tool does with the resolution -----------------------------------------------

test('the resolved provider reaches the document as `provider`, through the byte-preserving write', () => {
  const agentRoot = scratchDir();
  const file = path.join(agentRoot, 'settings.json');
  fs.mkdirSync(agentRoot, { recursive: true });
  fs.writeFileSync(file, '{\n  "theme": "dark",\n  "imageGeneration": {\r\n    "saveDir": "/tmp/assets"\r\n  }\n}\n');
  const before = fs.readFileSync(file, 'utf8');
  settings.writeImageSetting({ document: 'global', key: 'provider', value: 'codex', env: { PI_CODING_AGENT_DIR: agentRoot } });
  const after = fs.readFileSync(file, 'utf8');
  assert.equal(
    after,
    before.replace('"saveDir": "/tmp/assets"', '"saveDir": "/tmp/assets",\r\n    "provider": "codex"'),
    'only the new key was spliced in, in the indentation and line ending the block already used',
  );
  assert.equal(after.includes('"theme": "dark"'), true, 'the neighbouring keys are byte-identical');
  assert.equal(after.includes('\r\n    "saveDir"'), true, 'and so is every line ending');
  assert.equal(settings.selectedProvider(settings.readImageSettings({ env: { PI_CODING_AGENT_DIR: agentRoot } })), 'codex');
});

test('a provider value the block does not accept is refused instead of written', () => {
  const agentRoot = scratchDir();
  for (const value of ['local', 'openai:gpt-image-1', 'dall-e']) {
    assert.throws(
      () => settings.writeImageSetting({ document: 'global', key: 'provider', value, env: { PI_CODING_AGENT_DIR: agentRoot } }),
      (error) => error.code === 'invalid_value',
      value,
    );
  }
  assert.equal(fs.existsSync(path.join(agentRoot, 'settings.json')), false, 'nothing was written');
});

test('the provider labels the refusal uses are the roster\'s own', () => {
  assert.equal(providers.labelOf('codex'), providers.SUBSCRIPTION_LABEL);
  assert.equal(providers.labelOf('openai'), 'OpenAI');
  assert.equal(providers.labelOf('google'), 'Google Gemini');
  assert.equal(providers.labelOf('openrouter'), 'OpenRouter');
  assert.equal(providers.labelOf('local:sd15'), '', 'a local model is labelled by its catalog entry, never by the roster');
});
