'use strict';
// T12 (S9, S10, S13 — image-generation): `/image-generation`, one command with two sections.
//
// Every seam is synthetic and nothing here reaches the network, downloads a model or reads a
// real credential: a scripted picker, a fake Pi registry, a settings document and a local model
// directory inside a scratch OS temp directory, an injected catalog and an injected transport.
//
// The tests assert what a person observes — the picker lines in order, the confirmations, the
// notifications, the status lines — plus the two things the command must never do: write when
// it was cancelled, and download before the confirmation said what would be downloaded.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const command = require('../lib/image-generation/command.js');
const settings = require('../lib/image-generation/settings.js');
const catalog = require('../lib/image-generation/local/catalog.js');
const store = require('../lib/image-generation/local/store.js');

// The routing ids measured on this machine for `openai-codex` (S13). They are supplied by the
// test as Pi's catalog; the command itself never hardcodes one except the astra default.
const CODEX_ROUTING = [
  'gpt-5.6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-6-astra',
  'gpt-6-luna',
  'gpt-6-sol',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6.2-astra',
  'gpt-6.2-sol',
];

const scratch = [];

after(() => {
  for (const dir of scratch) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // The OS temp directory owns what it cannot remove.
    }
  }
});

function scratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-model-'));
  scratch.push(dir);
  return dir;
}

// One fixture per test: a scratch agent directory (the global settings document and the local
// model directory live under it) and a scratch project directory nothing is trusted from.
function fixture(trusted = false) {
  const root = scratchDir();
  const agent = path.join(root, 'agent');
  const project = path.join(root, 'project');
  fs.mkdirSync(agent, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return {
    root,
    agent,
    project,
    env: { PI_CODING_AGENT_DIR: agent },
    ctx: { cwd: project, isProjectTrusted: () => trusted },
    settingsFile: path.join(agent, 'settings.json'),
    projectSettingsFile: path.join(project, '.pi', 'settings.json'),
    modelsRoot: path.join(agent, 'image-models'),
  };
}

function readBlock(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))[settings.NAMESPACE];
}

// The picker the host offers, scripted: `selects` and `confirms` are answered in order, either
// with a value or with a function that receives the options (or the message) and picks one.
function picker(script = {}) {
  const selects = Array.isArray(script.selects) ? [...script.selects] : [];
  const confirms = Array.isArray(script.confirms) ? [...script.confirms] : [];
  const inputs = [];
  const selectCalls = [];
  const confirmCalls = [];
  const notifications = [];
  const statuses = [];
  const editor = [];
  return {
    selectCalls,
    confirmCalls,
    notifications,
    statuses,
    editor,
    notify(text, level) {
      notifications.push({ text, level });
    },
    setEditorText(text) {
      editor.push(text);
    },
    setStatus(key, text) {
      statuses.push({ key, text });
    },
    async select(title, options) {
      selectCalls.push({ title, options: [...options] });
      const next = selects.shift();
      return typeof next === 'function' ? next([...options]) : next;
    },
    async confirm(title, message) {
      confirmCalls.push({ title, message });
      const next = confirms.shift();
      return typeof next === 'function' ? next(message) : next;
    },
    onTerminalInput(handler) {
      inputs.push(handler);
      return () => {
        const index = inputs.indexOf(handler);
        if (index >= 0) inputs.splice(index, 1);
      };
    },
    pressEscape() {
      for (const handler of [...inputs]) handler('\u001b');
    },
    inputCount() {
      return inputs.length;
    },
  };
}

function registry(options = {}) {
  const statuses = options.statuses || {};
  const chat = options.chat || {};
  const image = options.image || [];
  const oauth = options.oauth || {};
  return {
    statusReads: [],
    getProviderAuthStatus(provider) {
      this.statusReads.push(provider);
      return Object.prototype.hasOwnProperty.call(statuses, provider)
        ? statuses[provider]
        : { configured: false };
    },
    // S32: Pi's status says nothing about OAuth; this second read does, and it is not a credential.
    isUsingOAuth(model) {
      if (Object.prototype.hasOwnProperty.call(oauth, model.provider)) return oauth[model.provider];
      return model.provider === 'openai-codex' || model.provider === 'codex-images';
    },
    getModels(provider) {
      if (provider === undefined) return Object.values(chat).flat();
      return chat[provider] || [];
    },
    getModelsOfType(type) {
      return type === 'image' ? image : [];
    },
    // A status surface never resolves a credential, and this command must not either.
    getProviderAuth() {
      throw new Error('the command must not resolve a credential');
    },
  };
}

async function run(f, extra = {}) {
  return command.runImageModelCommand({
    ctx: f.ctx,
    env: f.env,
    modelsRoot: f.modelsRoot,
    // No local runtime in a suite: the binding decides only whether an installed local model is
    // selectable, and every one of these tests is about the picker, not about local generation.
    binding: null,
    // T35: the runtime install is a seam here too, so no test runs npm. The default answers "fine"
    // so the model download follows it; the T35 tests inject the runner they are proving.
    ensureRuntime: async () => ({ ok: true }),
    ...extra,
  });
}

function texts(p) {
  return p.notifications.map((entry) => entry.text);
}

function assertNoHostText(p, f) {
  for (const entry of p.notifications) {
    assert.equal(entry.text.includes(f.root), false, 'no notification carries a raw path');
    assert.equal(/at .*:[0-9]+:[0-9]+/.test(entry.text), false, 'no notification carries a stack');
  }
}

// The digest of the bytes `transportWriting` writes, so a fixture install is decided by the same
// check a shipped one is.
function sha256OfBytes(length) {
  return require('node:crypto').createHash('sha256').update(Buffer.alloc(length)).digest('hex');
}

// A catalog whose weights are a few bytes, so a transport can write them for real. The sizes,
// the components, the licence and the RAM basis are the fields the confirmation must state. T29: an
// entry is made of components, and a preset reuses a base entry's file instead of copying it.
function tinyCatalog() {
  return [
    {
      id: 'tiny',
      label: 'Tiny Model',
      family: 'stable-diffusion',
      focus: 'general',
      license: 'Apache-2.0',
      components: [
        {
          role: 'checkpoint',
          file: 'tiny.safetensors',
          source: 'https://example.invalid/tiny.safetensors',
          downloadBytes: 4096,
          sha256: sha256OfBytes(4096),
        },
      ],
      requires: [],
      minRamBytes: 2000000000,
      ramBasis: 'estimate',
      cpuPractical: null,
    },
    {
      id: 'tiny-nc',
      label: 'Tiny Non-Commercial',
      family: 'flux',
      focus: 'pixel-art',
      license: 'Tiny Research License (NON-COMMERCIAL)',
      components: [
        {
          role: 'lora',
          file: 'tiny-nc.safetensors',
          source: 'https://example.invalid/tiny-nc.safetensors',
          downloadBytes: 8192,
          sha256: sha256OfBytes(8192),
        },
      ],
      requires: ['tiny'],
      minRamBytes: 8000000000,
      ramBasis: 'estimate',
      cpuPractical: null,
    },
  ];
}

function transportWriting(bytes, hooks = {}) {
  const calls = [];
  const transport = async (request) => {
    calls.push(request);
    if (typeof request.onProgress === 'function') request.onProgress({ receivedBytes: 0, totalBytes: bytes });
    if (typeof hooks.beforeWrite === 'function') hooks.beforeWrite(request);
    fs.writeFileSync(request.target, Buffer.alloc(bytes));
    if (typeof request.onProgress === 'function') request.onProgress({ receivedBytes: bytes, totalBytes: bytes });
  };
  transport.calls = calls;
  return transport;
}

// --- 1. the two entries, and each list inside them ---------------------------------------

test('1. the entry screen offers exactly two entries; External providers opens the roster', async () => {
  const f = fixture();
  const ui = picker({ selects: ['External providers', 'Back', 'Local models', 'Cancel'] });
  const result = await run(f, {
    ui,
    registry: registry({
      statuses: {
        'openai-codex': { configured: true, source: 'stored' },
        openai: { configured: true, source: 'environment' },
        google: { configured: false, source: 'stored' },
        openrouter: { configured: false },
      },
      chat: { 'openai-codex': CODEX_ROUTING.map((id) => ({ id, type: 'chat' })) },
    }),
  });

  assert.equal(ui.selectCalls[0].title, 'Image generation');
  assert.deepEqual(ui.selectCalls[0].options, ['External providers', 'Local models', 'Cancel'],
    'the old flat list is gone: only the two entries, then cancel');

  assert.equal(ui.selectCalls[1].title, 'External providers');
  const providerLines = ui.selectCalls[1].options.filter((line) => !line.startsWith('Use as image provider: '));
  assert.equal(providerLines.length, 4 + 2, 'codex plus the three providers Pi knows, then Back and Cancel');
  assert.equal(providerLines[0], 'Codex (ChatGPT subscription) · ready · default: gpt-6-astra',
    'codex is the subscription provider, shown with its readiness and model');
  assert.match(providerLines[1], /^OpenAI · ready · /);
  assert.match(providerLines[2], /^Google Gemini · no key · /);
  assert.match(providerLines[3], /^OpenRouter · no key · /);
  assert.equal(providerLines[providerLines.length - 2], 'Back');
  assert.equal(providerLines[providerLines.length - 1], 'Cancel');
  assert.deepEqual(
    ui.selectCalls[1].options.filter((line) => line.startsWith('Use as image provider: ')),
    [
      'Use as image provider: Codex (ChatGPT subscription)',
      'Use as image provider: OpenAI',
      'Use as image provider: Google Gemini',
      'Use as image provider: OpenRouter',
    ],
    'the select fallback keeps the d capability with one explicit row per provider',
  );

  assert.equal(ui.selectCalls[2].options[0], 'External providers', 'Back returns to the two entries');
  assert.equal(ui.selectCalls[3].title, 'Local models');
  const localLines = ui.selectCalls[3].options.filter((line) => line.startsWith('local · '));
  assert.equal(localLines.length, catalog.LOCAL_MODELS.length, 'every catalog entry has a row');
  for (const line of localLines) {
    assert.match(line, /^local · .+ · (installed|not installed) · .+$/, 'each row says local and whether it is installed');
  }

  assert.equal(result.cancelled, true);
  assert.equal(fs.existsSync(f.settingsFile), false, 'a cancelled command writes no settings document');
  assertNoHostText(ui, f);
});

// --- 2. the four statuses --------------------------------------------------------------

test('2. every provider row renders its readiness: ready, no key, no login, unconfigured', async () => {
  const f = fixture();
  const ui = picker({ selects: ['External providers', 'Cancel'] });
  await run(f, {
    ui,
    registry: registry({
      statuses: {
        // S32: only the subscription can read `no login`, and a key provider cannot.
        'openai-codex': { configured: false, source: 'stored' },
        openai: { configured: true, source: 'environment' },
        google: { configured: false, source: 'stored' },
        openrouter: {},
      },
      chat: { 'openai-codex': CODEX_ROUTING.map((id) => ({ id })) },
    }),
  });
  const labels = ui.selectCalls[1].options
    .filter((line) => !line.startsWith('Use as image provider: ') && line !== 'Back' && line !== 'Cancel')
    .map((line) => line.split(' · ')[1]);
  assert.deepEqual(labels, ['no login', 'ready', 'no key', 'unconfigured'], 'the four readiness labels, once each');
});

// --- 3. the codex routing list and its default ------------------------------------------

test('3. codex offers the routing ids Pi lists, and defaults to the astra id when it is listed', async () => {
  const f = fixture();
  const ui = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
      'Cancel',
    ],
  });
  await run(f, {
    ui,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: { 'openai-codex': CODEX_ROUTING.map((id) => ({ id, type: 'chat' })) },
    }),
  });

  assert.equal(ui.selectCalls[2].title, 'Codex (ChatGPT subscription) model', 'the provider opens its model list');
  const modelOptions = ui.selectCalls[2].options;
  assert.deepEqual(modelOptions.slice(0, -1), [
    'gpt-5.6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-6-astra · default',
    'gpt-6-luna',
    'gpt-6-sol',
    'gpt-6.1-sol',
    'gpt-6.1-terra',
    'gpt-6.2-astra',
    'gpt-6.2-sol',
  ], 'exactly the ids Pi lists, with the astra default marked');
  assert.equal(modelOptions[modelOptions.length - 1], 'Cancel');
});

test('3b. without the astra id the default is the newest listed, then the session model', async () => {
  const f = fixture();
  const newestFirst = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
      'Cancel',
    ],
  });
  await run(f, {
    ui: newestFirst,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: { 'openai-codex': ['gpt-5.6-sol', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6.2-sol'].map((id) => ({ id })) },
    }),
  });
  assert.deepEqual(
    newestFirst.selectCalls[2].options.slice(0, -1),
    ['gpt-5.6-sol', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6.2-sol · default'],
    'no astra listed, so the newest version is the default',
  );

  const sessionFirst = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
      'Cancel',
    ],
  });
  await run(f, {
    ui: sessionFirst,
    ctx: {
      cwd: f.project,
      isProjectTrusted: () => false,
      model: { provider: 'openai-codex', id: 'gpt-6-sol' },
    },
    registry: registry({ statuses: { 'openai-codex': { configured: true, source: 'stored' } } }),
  });
  assert.deepEqual(
    sessionFirst.selectCalls[2].options.slice(0, -1),
    ['gpt-6-sol · default'],
    'nothing listed, so the session\'s own codex model is the only entry and the default',
  );
});

// --- 4. the stored model is marked as current -------------------------------------------

test('4. the stored model is marked as current in the provider row and in its model list', async () => {
  const f = fixture();
  fs.writeFileSync(f.settingsFile, `{"imageGeneration": {"codexModel": "gpt-6-sol"}, "other": 1}\n`);
  const ui = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
      'Cancel',
    ],
  });
  await run(f, {
    ui,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: { 'openai-codex': CODEX_ROUTING.map((id) => ({ id })) },
    }),
  });
  const providerLine = ui.selectCalls[1].options.find((line) => line.startsWith('Codex (ChatGPT subscription)'));
  assert.equal(providerLine, 'Codex (ChatGPT subscription) · ready · current: gpt-6-sol');
  assert.ok(ui.selectCalls[2].options.includes('gpt-6-sol · current'), 'the model list marks the stored model');

  // A bare legacy id belongs to no provider here: guessing one would be the lie this command closes.
  const bare = fixture();
  fs.writeFileSync(bare.settingsFile, '{"imageGeneration": {"model": "gpt-6-sol"}}\n');
  const bareUi = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
      'Cancel',
    ],
  });
  await run(bare, {
    ui: bareUi,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: { 'openai-codex': [{ id: 'gpt-6-sol', type: 'chat' }] },
    }),
  });
  assert.equal(
    bareUi.selectCalls[1].options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
    'Codex (ChatGPT subscription) · ready · default: gpt-6-sol',
    'a bare stored id is not shown as this provider\'s current model',
  );
  assert.equal(bareUi.selectCalls[2].options.includes('gpt-6-sol · current'), false, 'and its model list marks nothing current');
});

// --- 5. effort only when the model reports values ----------------------------------------

test('5. effort is offered only for a model that reports values, and only a level is stored', async () => {
  const f = fixture();
  const reporting = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('Codex (ChatGPT subscription)')),
      'gpt-6-astra · default',
      'high',
    ],
  });
  await run(f, {
    ui: reporting,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: {
        'openai-codex': [
          { id: 'gpt-6-astra', type: 'chat', reasoning: true, thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null } },
        ],
      },
    }),
  });
  assert.equal(reporting.selectCalls[3].title, 'Codex (ChatGPT subscription) · gpt-6-astra effort', 'the model, then its effort');
  assert.deepEqual(reporting.selectCalls[3].options, ['low', 'medium', 'high', 'Cancel'], 'only the values the model reports');
  assert.deepEqual(readBlock(f.settingsFile), { codexModel: 'gpt-6-astra', codexEffort: 'high' }, "the model and effort are stored under that provider's own keys");
  assert.deepEqual(texts(reporting), ['Image model: codex:gpt-6-astra · effort high · saved in Pi\'s global image settings.']);

  const plain = fixture();
  const silent = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'gpt-image-1 · default',
      'default',
    ],
  });
  await run(plain, {
    ui: silent,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });
  assert.deepEqual(silent.selectCalls[3].options, ['default', 'Cancel'], 'a model that reports none offers only the default');
  assert.deepEqual(readBlock(plain.settingsFile), { openaiModel: 'gpt-image-1' }, 'the default is never stored as a level');
});

// --- 5c. every pick is written under that provider's own key -----------------------------

test('5c. every picker selection is stored under its own provider\'s key, never another provider\'s', async () => {
  const openrouterModel = { provider: 'openrouter', id: 'black-forest-labs/flux.2-pro', name: 'FLUX 2 Pro', type: 'image', input: ['text'] };
  const cases = [
    {
      row: 'Codex (ChatGPT subscription)',
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: { 'openai-codex': [{ id: 'gpt-6.2-sol', type: 'chat' }] },
      modelLine: 'gpt-6.2-sol · default',
      stored: { codexModel: 'gpt-6.2-sol' },
      label: 'codex:gpt-6.2-sol',
    },
    {
      row: 'OpenAI · ',
      statuses: { openai: { configured: true, source: 'environment' } },
      modelLine: 'gpt-image-1-mini',
      stored: { openaiModel: 'gpt-image-1-mini' },
      label: 'openai:gpt-image-1-mini',
    },
    {
      row: 'Google Gemini · ',
      statuses: { google: { configured: true, source: 'environment' } },
      modelLine: 'gemini-3-pro-image-preview',
      stored: { googleModel: 'gemini-3-pro-image-preview' },
      label: 'google:gemini-3-pro-image-preview',
    },
    {
      row: 'OpenRouter · ',
      statuses: { openrouter: { configured: true, source: 'models_json_key' } },
      image: [openrouterModel],
      modelLine: 'black-forest-labs/flux.2-pro · default',
      stored: { openrouterModel: 'black-forest-labs/flux.2-pro' },
      label: 'openrouter:black-forest-labs/flux.2-pro',
    },
  ];
  for (const entry of cases) {
    const f = fixture();
    const ui = picker({ selects: ['External providers', (options) => options.find((line) => line.startsWith(entry.row)), entry.modelLine, 'default'] });
    await run(f, {
      ui,
      registry: registry({ statuses: entry.statuses, chat: entry.chat, image: entry.image }),
    });
    assert.deepEqual(readBlock(f.settingsFile), entry.stored, `${entry.row} stores ${JSON.stringify(entry.stored)}`);
    assert.deepEqual(texts(ui), [`Image model: ${entry.label} · saved in Pi's global image settings.`], 'the notice keeps the provider-qualified spelling');
  }
});

// --- 6. every cancel writes nothing and downloads nothing --------------------------------

test('6. cancelling anywhere writes nothing and downloads nothing', async () => {
  // The top picker.
  const top = fixture();
  const topUi = picker({ selects: [undefined] });
  const topTransport = transportWriting(4096);
  await run(top, { ui: topUi, registry: registry(), transport: topTransport });
  assert.equal(fs.existsSync(top.settingsFile), false);
  assert.equal(topTransport.calls.length, 0);

  // The model list.
  const model = fixture();
  const modelUi = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'Cancel',
    ],
  });
  await run(model, {
    ui: modelUi,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });
  assert.equal(fs.existsSync(model.settingsFile), false, 'a cancelled model list writes nothing');

  // The effort list: the model was already chosen, and still nothing is written.
  const effort = fixture();
  const effortUi = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'gpt-image-1 · default',
      undefined,
    ],
  });
  await run(effort, {
    ui: effortUi,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });
  assert.equal(fs.existsSync(effort.settingsFile), false, 'a cancelled effort writes nothing, not even the model');

  // The install confirmation.
  const install = fixture();
  const installUi = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Model'))],
    confirms: [false],
  });
  const installTransport = transportWriting(4096);
  await run(install, {
    ui: installUi,
    registry: registry(),
    catalog: tinyCatalog(),
    transport: installTransport,
  });
  assert.equal(installUi.confirmCalls.length, 1, 'the install asks first');
  assert.equal(installTransport.calls.length, 0, 'and refuses without a single byte downloaded');
  assert.deepEqual(store.listInstalled(install.modelsRoot, tinyCatalog()), []);
});

// --- 7. the confirmation says what is downloaded, before anything is ---------------------

test('7. the install confirmation states size, estimated RAM, format, family and licence first', async () => {
  const f = fixture();
  const ui = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('SDXL Base 1.0'))],
    confirms: [false],
  });
  await run(f, { ui, registry: registry(), catalog: catalog.LOCAL_MODELS });

  assert.equal(ui.confirmCalls.length, 1);
  const message = ui.confirmCalls[0].message;
  assert.equal(ui.confirmCalls[0].title, 'Install SDXL Base 1.0?');
  // The publisher's exact byte count, rendered: the figure a person accepts is the figure the
  // download is held to.
  assert.equal(catalog.confirmationData(catalog.localModel('sdxl-base-1.0')).downloadBytes, 6938078334,
    'the confirmation is built from the file\'s own byte length');
  assert.match(message, /^Download: 6\.94 GB$/m, 'the download size');
  assert.match(message, /^Memory: 8 GB of RAM \(estimated, not a measured minimum\)$/m, 'the memory figure, as an estimate');
  assert.match(message, /^Format: safetensors$/m);
  assert.match(message, /^Family: stable-diffusion-xl$/m);
  assert.match(message, /^Licence: CreativeML OpenRAIL\+\+-M$/m);
  assert.equal(/NON-COMMERCIAL/.test(message), false, 'a commercial licence is never called non-commercial');

  // T34: no SHIPPED entry carries a non-commercial licence any more, so the line that says so is
  // exercised on the fixture entry that does. Nothing about the rule is dropped with the entry.
  const nonCommercial = fixture();
  const nonCommercialUi = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Non-Commercial'))],
    confirms: [false],
  });
  await run(nonCommercial, { ui: nonCommercialUi, registry: registry(), catalog: tinyCatalog() });
  assert.match(nonCommercialUi.confirmCalls[0].message, /^Commercial use: not allowed; this licence is NON-COMMERCIAL\.$/m,
    'the non-commercial licence is stated as such, before the download is even accepted');
  assertNoHostText(ui, f);
});

// --- 8. install progress, one cancel path, and the installed row ------------------------

test('8. install reports progress, installs on success, and one escape cancels it', async () => {
  const f = fixture();
  const ui = picker({
    selects: [
      'Local models',
      (options) => options.find((line) => line.includes('Tiny Model')),
      (options) => options.find((line) => line.includes('Tiny Model') && line.includes('installed')),
    ],
    confirms: [true],
  });
  const transport = transportWriting(4096);
  await run(f, { ui, registry: registry(), catalog: tinyCatalog(), transport });

  assert.equal(transport.calls.length, 1);
  assert.match(transport.calls[0].source, /^https:\/\/example\.invalid\//, 'the catalog states the source');
  assert.equal(transport.calls[0].expectedBytes, 4096);
  const progress = ui.statuses.filter((entry) => entry.text !== undefined);
  assert.ok(progress.length >= 2, 'progress is reported while the bytes arrive');
  assert.match(progress[0].text, /^image-generation: downloading Tiny Model 0%$/);
  assert.match(progress[progress.length - 1].text, /^image-generation: downloading Tiny Model 100%$/);
  assert.equal(ui.statuses[ui.statuses.length - 1].text, undefined, 'the status is cleared afterwards');
  assert.deepEqual(texts(ui), ['Tiny Model is installed.']);
  assert.equal(ui.inputCount(), 0, 'the cancel listener is released');
  assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()).map((item) => item.id), ['tiny']);
  assert.ok(ui.selectCalls[2].options.some((line) => /^local · general · Tiny Model · installed · 4096 B on disk$/.test(line)),
    'the row now reads installed with the size on disk, and its focus first');

  // ONE cancel path: escape while the download runs.
  const cancelled = fixture();
  const cancelUi = picker({ selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Model'))], confirms: [true] });
  const aborting = async (request) => {
    cancelUi.pressEscape();
    request.onProgress({ receivedBytes: 1024, totalBytes: 4096 });
    throw new Error('transport aborted');
  };
  await run(cancelled, { ui: cancelUi, registry: registry(), catalog: tinyCatalog(), transport: aborting });
  assert.deepEqual(texts(cancelUi), ['The download was cancelled; nothing was installed.']);
  assert.deepEqual(store.listInstalled(cancelled.modelsRoot, tinyCatalog()), [], 'nothing was installed');
  assert.equal(cancelUi.inputCount(), 0, 'the cancel listener is released on the way out');

  // A transport failure that is not a cancel is one fixed sentence from the store that owns it.
  const broken = fixture();
  const brokenUi = picker({ selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Model'))], confirms: [true] });
  const short = transportWriting(10);
  await run(broken, { ui: brokenUi, registry: registry(), catalog: tinyCatalog(), transport: short });
  assert.equal(texts(brokenUi).length, 1);
  // The fixture states a digest, so the digest is what refuses the short file: a stated SHA-256
  // outranks the size window.
  assert.match(texts(brokenUi)[0], /is not the one the catalog states \(sha256\)/);
  assert.deepEqual(store.listInstalled(broken.modelsRoot, tinyCatalog()), []);
  assertNoHostText(brokenUi, broken);
});

// --- 9. removal names the file and its size ---------------------------------------------

test('9. removal asks with the file name and its size, and removes only that file', async () => {
  const f = fixture();
  await store.installModel({ root: f.modelsRoot, id: 'tiny', catalog: tinyCatalog(), transport: transportWriting(4096) });
  assert.equal(fs.existsSync(path.join(f.modelsRoot, 'tiny.safetensors')), true);

  const ui = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Model'))],
    confirms: [true],
  });
  await run(f, { ui, registry: registry(), catalog: tinyCatalog() });

  assert.equal(ui.confirmCalls.length, 1);
  assert.equal(ui.confirmCalls[0].title, 'Remove Tiny Model?');
  assert.match(ui.confirmCalls[0].message, /^File: tiny\.safetensors$/m, 'the file it deletes');
  assert.match(ui.confirmCalls[0].message, /^Size: 4096 B$/m, 'and its size');
  assert.deepEqual(texts(ui), ['Tiny Model was removed.']);
  assert.equal(fs.existsSync(path.join(f.modelsRoot, 'tiny.safetensors')), false);
});

// --- 9b. T29 (S33a): the focus on every local row ---------------------------------------

test('9b. every local row shows its focus before its label, in one compact line', async () => {
  const f = fixture();
  const ui = picker({ selects: ['Local models', 'Cancel'] });
  await run(f, { ui, registry: registry(), catalog: catalog.LOCAL_MODELS, transport: transportWriting(4096) });

  const rows = ui.selectCalls[1].options.filter((line) => line.startsWith('local · '));
  assert.equal(rows.length, catalog.LOCAL_MODELS.length);

  // The focus word comes first, and it is the entry's own: no model is invented for a focus that has
  // none. T34 (S34) left `brand` with no entry at all, and `game assets` had none either, so neither
  // word appears on a row.
  assert.deepEqual(rows, [
    'local · general · Stable Diffusion 1.5 · not installed · 4.27 GB',
    'local · general · SDXL Base 1.0 · not installed · 6.94 GB',
    'local · general · Z-Image-Turbo (GGUF Q4_0) · not installed · 6.52 GB',
    // S9: the one entry of its own focus follows the dominant one as its own run.
    'local · pixel art · Pixel Art XL (SDXL + LoRA) · not installed · 170.5 MB + base 6.94 GB',
  ]);
  assert.equal(rows.some((row) => row.startsWith('local · brand · ')), false, 'the empty brand focus is not offered');
  assert.equal(rows.some((row) => row.startsWith('local · game assets · ')), false, 'nor a focus nothing carries');
  assert.equal(catalog.focusLabelOf({ focus: 'brand' }), 'brand', 'and the word still answers for a focus nothing uses');
  for (const row of rows) {
    assert.ok(row.length <= 100, 'a row fits the panel width a person sees');
  }
});

// --- 9c. T29 (S33b): the confirmation facts of a preset, with and without its base ---------

test('9c. a preset\'s confirmation states the base, the files and the total, and the base only once', async () => {
  const catalogEntries = tinyCatalog();

  // Without the base installed, the confirmation says both are downloaded.
  const cold = fixture();
  const coldUi = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Non-Commercial'))],
    confirms: [false],
  });
  await run(cold, { ui: coldUi, registry: registry(), catalog: catalogEntries, transport: transportWriting(8192) });
  assert.equal(coldUi.confirmCalls[0].title, 'Install Tiny Non-Commercial?');
  const message = coldUi.confirmCalls[0].message;
  assert.match(message, /^Download: 12288 B$/m, 'the sum of the components that are not present');
  assert.match(message, /^Base: Tiny Model · 4096 B downloaded with it$/m);
  assert.match(message, /^File: tiny-nc\.safetensors \(8192 B\)$/m);
  assert.match(message, /^Focus: pixel art$/m);
  assert.match(message, /^Licence: Tiny Research License \(NON-COMMERCIAL\)$/m);
  assert.match(message, /^Commercial use: not allowed; this licence is NON-COMMERCIAL\.$/m);

  // With the base installed, only the adapter is left to download and the confirmation says so.
  const warm = fixture();
  await store.installModel({
    root: warm.modelsRoot,
    id: 'tiny',
    catalog: catalogEntries,
    transport: transportWriting(4096),
  });
  const warmUi = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Non-Commercial'))],
    confirms: [false],
  });
  await run(warm, { ui: warmUi, registry: registry(), catalog: catalogEntries });
  const warmMessage = warmUi.confirmCalls[0].message;
  assert.match(warmMessage, /^Download: 8192 B$/m, 'only the adapter is missing');
  assert.match(warmMessage, /^Base: Tiny Model · already installed$/m);
  assert.match(warmMessage, /^File: tiny-nc\.safetensors \(8192 B\)$/m);
  assert.equal(/Tiny Model · 4096 B downloaded with it/.test(warmMessage), false, 'the base is never downloaded twice');
  assertNoHostText(warmUi, warm);
});

// --- 9d. T29/T34: the base of an installed preset cannot be removed -------------------------

test('9d. removing a base that an installed preset needs is refused with one fixed sentence', async () => {
  const f = fixture();
  // The shipped pair after T34: `pixel-art-xl` requires `sdxl-base-1.0`, so the base cannot go first.
  // The files are placeholders — the store lists an entry by the names its components state.
  fs.mkdirSync(f.modelsRoot, { recursive: true });
  fs.writeFileSync(path.join(f.modelsRoot, 'sdxl-base-1.0.safetensors'), Buffer.alloc(2048));
  fs.writeFileSync(path.join(f.modelsRoot, 'pixel-art-xl.safetensors'), Buffer.alloc(1024));

  const ui = picker({
    selects: ['Local models', (options) => options.find((line) => line.includes('SDXL Base 1.0'))],
    confirms: [true],
  });
  await run(f, { ui, registry: registry(), catalog: catalog.LOCAL_MODELS });

  assert.deepEqual(texts(ui), ['SDXL Base 1.0 is needed by Pixel Art XL (SDXL + LoRA): remove that first.']);
  assert.equal(ui.confirmCalls[0].title, 'Remove SDXL Base 1.0?', 'the confirmation is asked, and the store answers');
  assert.deepEqual(fs.readdirSync(f.modelsRoot).sort(), ['pixel-art-xl.safetensors', 'sdxl-base-1.0.safetensors'],
    'nothing was deleted');

  // The preset itself can still be removed, and its confirmation lists only its own file.
  const presetUi = picker({
    selects: ['Local models', (options) => options.find((line) => line.startsWith('local · pixel art ·'))],
    confirms: [true],
  });
  await run(f, { ui: presetUi, registry: registry(), catalog: catalog.LOCAL_MODELS });
  assert.match(presetUi.confirmCalls[0].message, /^File: pixel-art-xl\.safetensors$/m);
  assert.match(presetUi.confirmCalls[0].message, /^Size: 1024 B$/m);
  assert.deepEqual(fs.readdirSync(f.modelsRoot), ['sdxl-base-1.0.safetensors'], 'the base is still installed');
  assert.deepEqual(texts(presetUi), ['Pixel Art XL (SDXL + LoRA) was removed.']);
});

// --- 10. the refusal sentences ----------------------------------------------------------

test('10. a refused provider, a missing transport and a failed write each say one fixed sentence', async () => {
  const f = fixture();
  const declined = picker({
    selects: ['External providers', 'Use as image provider: OpenAI'],
  });
  const declinedRegistry = registry({ statuses: { openai: { configured: false, source: 'stored' } } });
  await run(f, { ui: declined, registry: declinedRegistry });
  assert.deepEqual(texts(declined), [
    'OpenAI is not connected or installed, so it cannot be the image provider.',
  ], 'S18\'s fixed refusal sentence, from selection.canSelect');
  assert.equal(declined.notifications[0].level, 'error');
  assert.equal(fs.existsSync(f.settingsFile), false, 'a refused provider writes nothing');

  // A MODEL still needs a connected provider: in the fallback, choosing the row of one that is not
  // connected is the S31b login hand-off, and the list is shown again. `d` is still refused alone.
  assert.equal(declined.selectCalls[2].title, 'External providers', 'the list is shown again, not a model choice');
  assert.deepEqual(declined.selectCalls.map((call) => call.title), ['Image generation', 'External providers', 'External providers'],
    'two picker levels and no model choice');

  const noTransport = fixture();
  const noTransportUi = picker({ selects: ['Local models', (options) => options.find((line) => line.includes('Tiny Model'))], confirms: [true] });
  await run(noTransport, { ui: noTransportUi, registry: registry(), catalog: tinyCatalog() });
  assert.deepEqual(texts(noTransportUi), [
    'image-generation cannot download that model: this build has no download transport. Nothing was downloaded.',
  ]);
  assert.deepEqual(store.listInstalled(noTransport.modelsRoot, tinyCatalog()), []);

  const blocked = fixture();
  const blocker = path.join(blocked.root, 'blocked-agent');
  fs.writeFileSync(blocker, 'not a directory');
  const writeUi = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'gpt-image-1 · default',
      'default',
    ],
  });
  await run(blocked, {
    ui: writeUi,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
    env: { PI_CODING_AGENT_DIR: blocker },
  });
  assert.deepEqual(texts(writeUi), ['The choice could not be saved in Pi\'s image settings document.']);
  assertNoHostText(writeUi, blocked);
});

// --- 11. the settings write stays byte preserving ---------------------------------------

test('11. the stored choice splices one key and leaves the rest of Pi\'s document alone', async () => {
  const f = fixture();
  const document = [
    '{',
    '    "theme": {"name": "dark"},',
    '    "imageGeneration": {',
    '        "outputFormat": "webp",',
    '        "model": "openai:gpt-image-1"',
    '    },',
    '    "tail": {"keep": true}',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(f.settingsFile, document);

  const ui = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'gpt-image-1-mini',
      'default',
    ],
  });
  await run(f, {
    ui,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });

  // T26: the pick lands under that provider's own key, so the pre-existing legacy "model" key is
  // left exactly as its owner wrote it and only one new key is spliced in.
  const after = fs.readFileSync(f.settingsFile, 'utf8');
  assert.equal(
    after,
    document.replace('        "model": "openai:gpt-image-1"', '        "model": "openai:gpt-image-1",\n        "openaiModel": "gpt-image-1-mini"'),
    'only the new key was added; indentation, the other keys and the tail are byte identical',
  );
});

// --- 12. the shipped surface --------------------------------------------------------------

test('12. the extension registers /image-generation with one fixed description, and the handler runs the flow', async () => {
  const { loadExtension } = require('./fixtures/load-extension.js');
  const loaded = await loadExtension({});
  const registered = loaded.commands.get('image-generation');
  assert.ok(registered, 'the command is registered beside /warp, /odd and the image tool');
  assert.equal(
    registered.description,
    "Choose the image model: Pi's external providers with their readiness and model, or a local model to install or remove; d saves the global default, s saves the project provider",
  );
  assert.equal(typeof registered.handler, 'function');

  const ui = picker({ selects: [undefined] });
  await registered.handler('', {
    ui,
    cwd: process.cwd(),
    isProjectTrusted: () => false,
    modelRegistry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });
  assert.equal(ui.selectCalls.length, 1, 'the registered handler opens the same picker');
  assert.equal(ui.selectCalls[0].title, 'Image generation');

  // Without the published shell API nothing registers at all, so no picker is left behind.
  const { SHELL_SLOT } = require('./fixtures/load-extension.js');
  const published = globalThis[SHELL_SLOT];
  delete globalThis[SHELL_SLOT];
  try {
    const bare = await loadExtension({}, { shellApi: false });
    assert.equal(bare.commands.has('image-generation'), false);
  } finally {
    globalThis[SHELL_SLOT] = published;
  }
});

// --- 13. a picker the host cannot draw is never silent ------------------------------------

// T25: the one fixed sentence a host that cannot draw the dialog reports. It names the picker and
// says nothing was changed; it never carries the host's own message, a path or a stack.
const PICKER_FAILED = 'image-generation could not show its picker: the host failed to draw the dialog. Nothing was changed.';

async function registeredHandler(f, ctxOverrides = {}) {
  const { loadExtension } = require('./fixtures/load-extension.js');
  const loaded = await loadExtension({});
  const registered = loaded.commands.get('image-generation');
  assert.ok(registered, 'the command is registered');
  return (ctx) => registered.handler('', {
    cwd: f.project,
    isProjectTrusted: () => false,
    modelRegistry: registry(),
    ...ctxOverrides,
    ...ctx,
  });
}

test('13. a picker the host fails to draw becomes one fixed error sentence, never a stack', async () => {
  const f = fixture();
  const handler = await registeredHandler(f);
  const notifications = [];
  const failing = {
    select() {
      throw new Error(`the dialog could not open (${f.root}/host.js:12:3)`);
    },
    notify(text, level) {
      notifications.push({ text, level });
    },
  };

  await assert.doesNotReject(handler({ ui: failing }), 'a host that cannot draw the picker does not take the session down');
  assert.deepEqual(notifications, [{ text: PICKER_FAILED, level: 'error' }], 'exactly one error notification, the fixed sentence');
  for (const entry of notifications) {
    assert.equal(entry.text.includes(f.root), false, 'no raw path');
    assert.equal(/could not open/.test(entry.text), false, 'never the host\'s own message');
    assert.equal(/at .*:[0-9]+:[0-9]+/.test(entry.text), false, 'no stack');
  }
  assert.equal(fs.existsSync(f.settingsFile), false, 'a failed picker writes nothing');
});

test('13b. a broken UI is the only silent path: no notify, no ui, and a notify that throws', async () => {
  const f = fixture();
  const handler = await registeredHandler(f);

  // A UI with a picker but no notifications channel: nothing can be reported, and nothing throws.
  const withoutNotify = { select() { throw new Error('dialog exploded'); } };
  await assert.doesNotReject(handler({ ui: withoutNotify }), 'a UI without notify does not throw out of the handler');

  // A UI whose notify itself throws is the same case: the session survives it.
  const throwingNotify = {
    select() { throw new Error('dialog exploded'); },
    notify() { throw new Error('no notifications channel'); },
  };
  await assert.doesNotReject(handler({ ui: throwingNotify }), 'a notify that throws does not throw out of the handler');

  // No UI at all.
  await assert.doesNotReject(handler({}), 'a host with no ui does not throw out of the handler');
  await assert.doesNotReject(handler({ ui: undefined }), 'an undefined ui does not throw out of the handler');
});

test('13c. the run function keeps its own no-ui result, and its handler adds no notification', async () => {
  const f = fixture();
  assert.deepEqual(
    await run(f, {}),
    { ok: false, cancelled: false, changed: false, reason: 'no-ui' },
    'the pure function keeps its no-ui shape; the sentence belongs to the registered handler',
  );
});

test('13d. a run that draws its picker is unchanged: a cancel reports nothing, success its own sentence', async () => {
  const f = fixture();
  const handler = await registeredHandler(f);
  const notifications = [];
  const cancelling = picker({ selects: [undefined] });
  cancelling.notify = (text, level) => notifications.push({ text, level });
  await handler({ ui: cancelling });
  assert.deepEqual(notifications, [], 'a plain cancel adds no failure notification');

  // Success keeps exactly the notification it already had, with no level.
  const succeeded = picker({
    selects: [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'gpt-image-1 · default',
      'default',
    ],
  });
  await run(f, {
    ui: succeeded,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });
  assert.deepEqual(succeeded.notifications, [
    { text: "Image model: openai:gpt-image-1 · saved in Pi's global image settings.", level: undefined },
  ], 'only the existing success sentence');
});

// --- 14. the T27 panel mounts through ctx.ui.custom -------------------------------------

// A host that offers `ctx.ui.custom`: each mount receives a scripted key sequence and drives the
// real pure view the command builds, resolving with the effect the view hands to `done`.
function panelHost(script, answers) {
  const mounts = [];
  const notifications = [];
  const editor = [];
  const selectCalls = [];
  const remaining = script.map((keys) => [...keys]);
  const remainingAnswers = Array.isArray(answers) ? [...answers] : null;
  return {
    mounts,
    notifications,
    editor,
    selectCalls,
    notify(text, level) {
      notifications.push({ text, level });
    },
    setEditorText(text) {
      editor.push(text);
    },
    select(title, options) {
      if (remainingAnswers === null) throw new Error('the select fallback must not run when the panel mounts');
      selectCalls.push({ title, options: [...options] });
      const next = remainingAnswers.shift();
      return Promise.resolve(typeof next === 'function' ? next([...options]) : next);
    },
    custom(factory, options) {
      const keys = remaining.shift() || [];
      return new Promise((resolve) => {
        const hostTui = { terminal: { rows: 30 }, requestRender() {} };
        const view = factory(hostTui, null, {}, resolve);
        const firstFrame = strip(view.render(100));
        mounts.push({ options, view, keys, firstFrame });
        for (const key of keys) view.handleInput(key);
      });
    },
  };
}

test('14. a host with ctx.ui.custom mounts the T27 panel: two entries, d writes the provider, esc closes', async () => {
  const f = fixture();
  const ui = panelHost([['\r', 'd'], ['\u001b']]);
  const result = await run(f, {
    ui,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: { 'openai-codex': CODEX_ROUTING.map((id) => ({ id })) },
    }),
  });

  assert.equal(result.changed, true);
  assert.equal(ui.mounts.length, 2, 'the panel is mounted again after the write, with the fresh header');
  assert.deepEqual(ui.mounts[0].options, {
    overlay: true,
    overlayOptions: { anchor: 'bottom-center', width: '100%', margin: 0, maxHeight: 24 },
  }, 'the `/warp` panel geometry');
  assert.match(ui.mounts[0].firstFrame, /╭─ Image generation ─/, 'the entry screen is the first frame');
  assert.deepEqual(ui.mounts[0].firstFrame.split('\n').slice(4, 6).map((line) => line.slice(2, -2).trim()),
    ['▸ External providers', 'Local models'], 'two focusable entries, and headers above them');
  assert.match(ui.mounts[1].firstFrame, /provider: codex/, 'the header reads the new selection');
  assert.deepEqual(readBlock(f.settingsFile), { provider: 'codex' });
  assert.deepEqual(texts({ notifications: ui.notifications }), [
    "Image provider: codex · saved in Pi's global image settings.",
  ]);

  // The refusal path posts the sentence and changes nothing; the panel stays open until esc.
  const refused = fixture();
  const refusalUi = panelHost([['\r', '\u001b[B', 'd', '\u001b', '\u001b']]);
  const refusedResult = await run(refused, {
    ui: refusalUi,
    registry: registry({ statuses: { openai: { configured: false, source: 'stored' } } }),
  });
  assert.equal(refusedResult.cancelled, true);
  assert.equal(refusalUi.mounts.length, 1, 'a refusal does not remount or close the panel');
  assert.deepEqual(texts({ notifications: refusalUi.notifications }), [
    'OpenAI is not connected or installed, so it cannot be the image provider.',
  ]);
  assert.equal(fs.existsSync(refused.settingsFile), false, 'a refused d writes nothing');
});

function strip(lines) {
  return lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
}

// --- 15. the command is /image-generation (S21) -------------------------------------------

// S21 renamed the command. It is RENAMED and not aliased: one registration under the new id and
// none under the old one, because an alias would be a ninth command and invariant 3 stays at
// eight. The name is also what a person reads, so every shipped file they can open spells it the
// new way; the file names and the internal identifiers are deliberately unchanged.
test('15. the command is /image-generation, /image-model is not registered, and no shipped file spells /image-model', async () => {
  const { loadExtension } = require('./fixtures/load-extension.js');
  const loaded = await loadExtension({});
  assert.equal(loaded.commands.has('image-generation'), true, 'the picker registers under the new name');
  assert.equal(loaded.commands.has('image-model'), false, 'and the old name is not a second command');
  assert.equal(loaded.commands.size, 8, 'still exactly eight commands: the rename is not a ninth');

  const root = path.join(__dirname, '..');
  const offenders = [];
  const scan = (target) => {
    if (fs.statSync(target).isDirectory()) {
      for (const entry of fs.readdirSync(target)) scan(path.join(target, entry));
      return;
    }
    if (!/\.(?:js|ts|md|json)$/.test(target)) return;
    if (fs.readFileSync(target, 'utf8').includes('/image-model')) offenders.push(path.relative(root, target));
  };
  for (const dir of ['lib', 'extensions', 'skills']) scan(path.join(root, dir));
  scan(path.join(root, 'README.md'));
  assert.deepEqual(offenders, [], 'no shipped file names the old command');
});

// --- 16. two scopes: `d` writes the global document, `s` the project one (S31a) -----------

const PROJECT_REFUSED = 'This project is not trusted by Pi, so the image provider cannot be saved for it: use d for the global default or trust the project first.';

function codexReady() {
  return registry({
    statuses: { 'openai-codex': { configured: true, source: 'stored' } },
    chat: { 'openai-codex': CODEX_ROUTING.map((id) => ({ id })) },
  });
}

test('16. d writes only the global document of a trusted project, and the header names the global scope', async () => {
  const f = fixture(true);
  const ui = panelHost([['\r', 'd'], ['\u001b']]);
  const result = await run(f, { ui, registry: codexReady() });

  assert.equal(result.changed, true);
  assert.deepEqual(readBlock(f.settingsFile), { provider: 'codex' }, 'd is the global default');
  assert.equal(fs.existsSync(f.projectSettingsFile), false, 'd never writes the project document');
  assert.match(ui.mounts[1].firstFrame, /provider: codex · global/, 'the header names the scope that supplies it');
  assert.deepEqual(texts({ notifications: ui.notifications }), [
    "Image provider: codex · saved in Pi's global image settings.",
  ]);
});

test('16b. s writes only the project document, and the header names the project scope', async () => {
  const f = fixture(true);
  const ui = panelHost([['\r', 's'], ['\u001b']]);
  const result = await run(f, { ui, registry: codexReady() });

  assert.equal(result.changed, true);
  assert.equal(fs.existsSync(f.settingsFile), false, 's never writes the global document');
  assert.deepEqual(readBlock(f.projectSettingsFile), { provider: 'codex' }, 's is the project provider');
  assert.match(ui.mounts[1].firstFrame, /provider: codex · project/, 'the project value now supplies the provider');
  assert.deepEqual(texts({ notifications: ui.notifications }), [
    "Image provider: codex · saved in Pi's project image settings.",
  ]);
});

test('16c. s on an untrusted or unwritable project posts one fixed sentence and writes nothing', async () => {
  const untrusted = fixture(false);
  const untrustedUi = panelHost([['\r', 's'], ['\u001b']]);
  const untrustedResult = await run(untrusted, { ui: untrustedUi, registry: codexReady() });
  assert.equal(untrustedResult.changed, false);
  assert.deepEqual(texts({ notifications: untrustedUi.notifications }), [PROJECT_REFUSED]);
  assert.equal(untrustedUi.notifications[0].level, 'error');
  assert.equal(fs.existsSync(untrusted.settingsFile), false, 'nothing is written to the global document either');
  assert.equal(fs.existsSync(untrusted.projectSettingsFile), false);

  // Trusted, but the project has no writable `.pi` directory: the same one sentence, no write.
  const blocked = fixture(true);
  fs.writeFileSync(path.join(blocked.project, '.pi'), 'not a directory');
  const blockedUi = panelHost([['\r', 's'], ['\u001b']]);
  await run(blocked, { ui: blockedUi, registry: codexReady() });
  assert.deepEqual(texts({ notifications: blockedUi.notifications }), [PROJECT_REFUSED]);
  assert.equal(fs.existsSync(blocked.settingsFile), false);
  assertNoHostText(blockedUi, blocked);
});

// --- 17. the login hand-off for a provider that is not ready (S31b) -----------------------

const NOT_CONNECTED = 'OpenAI is not connected: press Enter to run /login openai.';

test('17. enter on a not-ready provider closes the panel, prefills /login <id> and writes nothing', async () => {
  const f = fixture();
  const ui = panelHost([['\r', '\u001b[B', '\r']]);
  const result = await run(f, {
    ui,
    registry: registry({ statuses: { openai: { configured: false, source: 'stored' } } }),
  });

  assert.deepEqual(ui.editor, ['/login openai'], 'the exact command Pi runs is prefilled');
  assert.equal(ui.mounts.length, 1, 'the panel closed instead of opening a model list');
  assert.deepEqual(texts({ notifications: ui.notifications }), [NOT_CONNECTED]);
  assert.equal(result.cancelled, true);
  assert.equal(result.changed, false);
  assert.equal(fs.existsSync(f.settingsFile), false, 'the hand-off writes nothing');
  assertNoHostText(ui, f);
});

test('17b. each provider hands off to the Pi login id the roster already carries', async () => {
  const expected = [['codex', 'codex-images'], ['openai', 'openai'], ['google', 'google'], ['openrouter', 'openrouter']];
  for (const [index, [id, loginId]] of expected.entries()) {
    const f = fixture();
    const keys = ['\r', ...Array(index).fill('\u001b[B'), '\r'];
    const ui = panelHost([keys]);
    await run(f, { ui, registry: registry() });
    assert.deepEqual(ui.editor, [`/login ${loginId}`], id);
    assert.equal(texts({ notifications: ui.notifications })[0].endsWith(`press Enter to run /login ${loginId}.`), true, id);
    assert.equal(fs.existsSync(f.settingsFile), false, 'and nothing is written');
  }
});

test('17c. a host without setEditorText gets the same notice, which names the command to type', async () => {
  const f = fixture();
  const ui = panelHost([['\r', '\u001b[B', '\r']]);
  delete ui.setEditorText;
  await run(f, { ui, registry: registry({ statuses: { openai: { configured: false, source: 'stored' } } }) });
  assert.deepEqual(texts({ notifications: ui.notifications }), [NOT_CONNECTED]);
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test('17d. the select fallback applies the same hand-off when a not-ready provider row is chosen', async () => {
  const f = fixture();
  const ui = picker({ selects: ['External providers', (options) => options.find((line) => line.startsWith('OpenAI · '))] });
  const result = await run(f, {
    ui,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' }, openai: { configured: false, source: 'stored' } },
    }),
  });
  assert.deepEqual(ui.editor, ['/login openai']);
  assert.deepEqual(texts(ui), [NOT_CONNECTED]);
  assert.equal(ui.selectCalls.length, 2, 'no model list follows the hand-off');
  assert.equal(result.cancelled, true);
  assert.equal(fs.existsSync(f.settingsFile), false);
});

test('17e. enter on a ready provider still opens its model choice and writes that model', async () => {
  const f = fixture();
  const ui = panelHost([['\r', '\r'], ['\u001b', '\u001b']], ['gpt-6-astra · default', 'default']);
  await run(f, { ui, registry: codexReady() });

  assert.equal(ui.selectCalls[0].title, 'Codex (ChatGPT subscription) model', 'the model list, not a login');
  assert.deepEqual(readBlock(f.settingsFile), { codexModel: 'gpt-6-astra' });
  assert.deepEqual(ui.editor, [], 'a ready provider needs no login hand-off');
});

// --- 18. T35 (S35): the local runtime installs with the first local model ------------------

// The ONE extra confirmation line, and the ONE failure sentence, both pinned verbatim: a person
// reads them, and the sentence carries the exact manual command with the path filled in.
const RUNTIME_LINE = 'Runtime: missing · installs with the model';
const RUNTIME_COMMAND = (prefix) => `npm install --prefix ${prefix} stable-diffusion-cpp-node-api@0.15.0`;
const RUNTIME_FAILED = (prefix) => `The local image runtime could not be installed, so no model was downloaded: run \`${RUNTIME_COMMAND(prefix)}\` and try again.`;

// The installed prefix: the agent directory `settings.js` resolves, plus one name.
const prefixOf = (f) => path.join(f.agent, 'npm');
const readyBinding = () => ({ StableDiffusionContext: class { static create() {} } });

// The local list's row for one fixture entry, whatever its state reads.
const tinyRow = (options) => options.find((line) => line.includes('Tiny Model'));

test('18. the confirmation states the missing runtime only when the binding does not resolve', async () => {
  const missing = fixture();
  const missingUi = picker({ selects: ['Local models', tinyRow], confirms: [false] });
  await run(missing, { ui: missingUi, registry: registry(), catalog: tinyCatalog() });
  assert.match(missingUi.confirmCalls[0].message, new RegExp(`^${RUNTIME_LINE}$`, 'm'),
    'a binding this build does not have is one line the person reads before saying yes');

  // A binding that resolves is never mentioned, and the runner is never reached for it.
  const present = fixture();
  let runs = 0;
  const presentUi = picker({ selects: ['Local models', tinyRow], confirms: [false] });
  await run(present, {
    ui: presentUi,
    registry: registry(),
    catalog: tinyCatalog(),
    binding: readyBinding(),
    ensureRuntime: async () => {
      runs += 1;
      return { ok: true };
    },
  });
  assert.equal(/Runtime:/.test(presentUi.confirmCalls[0].message), false, 'no line when the binding resolves');
  assert.equal(runs, 0, 'and no install is attempted');
});

test('18b. a confirmed install installs the runtime once, and only then downloads the model', async () => {
  const f = fixture();
  const order = [];
  const ui = picker({ selects: ['Local models', tinyRow], confirms: [true] });
  const transport = transportWriting(4096, { beforeWrite: () => order.push('download') });
  let installs = 0;

  await run(f, {
    ui,
    registry: registry(),
    catalog: tinyCatalog(),
    transport,
    ensureRuntime: async () => {
      installs += 1;
      order.push('runtime');
      return { ok: true };
    },
  });

  assert.equal(installs, 1, 'exactly one runtime install, however many models a person installs later');
  assert.deepEqual(order, ['runtime', 'download'], 'the runtime comes before a single byte of weights');
  assert.equal(transport.calls.length, 1);
  assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()).map((entry) => entry.id), ['tiny']);
  assert.deepEqual(texts(ui), ['Tiny Model is installed.']);
});

test('18c. no npm, a failed install and a binding that still does not resolve each download nothing', async () => {
  for (const reason of ['no-npm', 'install-failed', 'still-missing']) {
    const f = fixture();
    const sentence = RUNTIME_FAILED(prefixOf(f));
    const ui = picker({ selects: ['Local models', tinyRow], confirms: [true] });
    const transport = transportWriting(4096);

    await run(f, {
      ui,
      registry: registry(),
      catalog: tinyCatalog(),
      transport,
      ensureRuntime: async () => ({ ok: false, reason, message: sentence }),
    });

    assert.deepEqual(texts(ui), [sentence], `${reason}: one fixed sentence naming the manual command`);
    assert.equal(ui.notifications[0].level, 'error');
    assert.equal(/at .*:[0-9]+:[0-9]+/.test(ui.notifications[0].text), false, `${reason}: never a stack`);
    assert.equal(transport.calls.length, 0, `${reason}: the transport is never called`);
    assert.equal(fs.existsSync(path.join(f.modelsRoot, 'tiny.safetensors')), false, `${reason}: no model file exists`);
    assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()), [], `${reason}: the entry stays not installed`);
  }
});

test('18d. the default runner spawns npm with one fixed argv and no shell, npm.cmd included on win32', async () => {
  const runtimeInstall = require('../lib/image-generation/local/runtime-install.js');
  const prefix = prefixOf(fixture());

  for (const [platform, command] of [['linux', 'npm'], ['darwin', 'npm'], ['win32', 'npm.cmd']]) {
    const calls = [];
    const execFile = (file, args, options, callback) => {
      calls.push({ file, args, options });
      callback(null, '', '');
    };
    const answer = await runtimeInstall.createNpmInstall({ execFile, platform })({ prefix });
    assert.equal(answer.ok, true, `${platform}: a clean exit is an answer, not yet success`);
    assert.equal(calls.length, 1, `${platform}: one attempt, never a retry`);
    assert.equal(calls[0].file, command, `${platform}: the npm that platform has`);
    assert.deepEqual(calls[0].args, [
      'install',
      '--prefix',
      prefix,
      'stable-diffusion-cpp-node-api@0.15.0',
      '--no-audit',
      '--no-fund',
      '--loglevel',
      'error',
    ], `${platform}: the fixed argv, and no command string anywhere`);
    assert.equal(calls[0].options.shell, false, 'never a shell: nothing parses this');
    assert.equal(calls[0].options.timeout, 120000, 'bounded');
    assert.equal(calls[0].options.stdio[0], 'ignore', 'the child is given no stdin');
  }

  // `ENOENT` is the missing-npm answer, and the child's own output is never kept or printed.
  const execFile = (_file, _args, _options, callback) => {
    const error = Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' });
    callback(error, '', 'RAW NPM STDERR THAT MUST NEVER BE PRINTED');
  };
  const answer = await runtimeInstall.createNpmInstall({ execFile, platform: 'linux' })({ prefix });
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'ENOENT');
  assert.equal(JSON.stringify(answer).includes('RAW NPM STDERR'), false, 'the child\'s stderr is not carried either');
});

test('18e. ensureRuntime answers exactly the three reasons, and success only when the binding resolves', async () => {
  const runtimeInstall = require('../lib/image-generation/local/runtime-install.js');
  const env = { PI_CODING_AGENT_DIR: fixture().agent };
  const prefix = runtimeInstall.installPrefix(env);
  assert.equal(prefix, path.join(env.PI_CODING_AGENT_DIR, 'npm'), 'the agent directory settings.js resolves, plus one name');

  const created = [];
  const fsSeam = { mkdirSync: (target, options) => created.push([target, options]) };

  // Already resolvable: no install and no directory made.
  let installs = 0;
  assert.deepEqual(await runtimeInstall.ensureRuntime({
    env,
    fs: fsSeam,
    probe: readyBinding,
    install: async () => {
      installs += 1;
      return { ok: true };
    },
  }), { ok: true });
  assert.equal(installs, 0, 'a binding that resolves is never installed over');
  assert.deepEqual(created, []);

  // Success: the prefix is created, one install runs, and the re-probe is what decides.
  let probes = 0;
  assert.deepEqual(await runtimeInstall.ensureRuntime({
    env,
    fs: fsSeam,
    probe: () => ((probes += 1) > 1 ? readyBinding() : null),
    install: async (request) => {
      assert.equal(request.prefix, prefix);
      assert.equal(request.package, 'stable-diffusion-cpp-node-api@0.15.0');
      return { ok: true };
    },
  }), { ok: true });
  assert.ok(probes >= 2, 'the binding is probed again after the install');
  assert.deepEqual(created, [[prefix, { recursive: true }]], 'the install lands inside Pi\'s agent directory');

  // The three failures, each with the one sentence and the manual command filled in.
  const cases = [
    [{ ok: false, error: Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' }) }, 'no-npm'],
    [{ ok: false, error: new Error('npm exited 1') }, 'install-failed'],
    [{ ok: true }, 'still-missing'],
  ];
  for (const [answer, reason] of cases) {
    const failure = await runtimeInstall.ensureRuntime({ env, fs: fsSeam, probe: () => null, install: async () => answer });
    assert.equal(failure.ok, false, reason);
    assert.equal(failure.reason, reason);
    assert.equal(failure.message, RUNTIME_FAILED(prefix), `${reason}: the one sentence, with the path filled in`);
    assert.equal(failure.message.includes('\n'), false, `${reason}: one line`);
  }

  // A prefix that cannot be created is `install-failed` before anything is spawned.
  const unwritable = await runtimeInstall.ensureRuntime({
    env,
    probe: () => null,
    install: async () => {
      throw new Error('must not run');
    },
    fs: { mkdirSync: () => { throw new Error('EACCES'); } },
  });
  assert.equal(unwritable.reason, 'install-failed');
  assert.equal(unwritable.message, RUNTIME_FAILED(prefix));
});

test('18f. a cancelled confirmation installs neither the runtime nor the model', async () => {
  const f = fixture();
  let installs = 0;
  const ui = picker({ selects: ['Local models', tinyRow], confirms: [false] });
  const transport = transportWriting(4096);

  await run(f, {
    ui,
    registry: registry(),
    catalog: tinyCatalog(),
    transport,
    ensureRuntime: async () => {
      installs += 1;
      return { ok: true };
    },
  });

  assert.equal(installs, 0, 'the runtime runner is never reached');
  assert.equal(transport.calls.length, 0, 'and no model is downloaded');
  assert.deepEqual(texts(ui), []);
});

// --- 19. T36 (S36): the install block inside the mounted panel ---------------------------

// A host that mounts the real panel and lets the test watch it while a local install runs: every
// repaint the view asks for is captured, `confirm` answers like the host's dialog, and the mounted
// view stays reachable so a test can press a key mid-download.
function installHost(script, options = {}) {
  const mounts = [];
  const frames = [];
  const notifications = [];
  const statuses = [];
  const confirmCalls = [];
  const inputs = [];
  const confirms = Array.isArray(options.confirms) ? [...options.confirms] : [];
  const remaining = script.map((keys) => [...keys]);
  return {
    mounts,
    frames,
    notifications,
    statuses,
    confirmCalls,
    notify(text, level) {
      notifications.push({ text, level });
    },
    setStatus(key, text) {
      statuses.push({ key, text });
    },
    confirm(title, message) {
      confirmCalls.push({ title, message });
      const next = confirms.shift();
      if (typeof next === 'function') return Promise.resolve(next(message));
      return Promise.resolve(next === undefined ? true : next);
    },
    select() {
      throw new Error('the select fallback must not run when the panel mounts');
    },
    onTerminalInput(handler) {
      inputs.push(handler);
      return () => {
        const index = inputs.indexOf(handler);
        if (index >= 0) inputs.splice(index, 1);
      };
    },
    custom(factory) {
      const keys = remaining.shift() || [];
      return new Promise((resolve) => {
        const paint = () => frames.push(strip(view.render(100)));
        const hostTui = { terminal: { rows: 30 }, requestRender: paint };
        const view = factory(hostTui, null, {}, resolve);
        mounts.push({ view, keys, firstFrame: strip(view.render(100)) });
        for (const key of keys) view.handleInput(key);
      });
    },
  };
}

// A transport that reports the bytes a person sees: half of them, then all of them.
function transportReporting(bytes) {
  const calls = [];
  const transport = async (request) => {
    calls.push(request);
    request.onProgress({ receivedBytes: Math.floor(bytes / 2), totalBytes: bytes });
    fs.writeFileSync(request.target, Buffer.alloc(bytes));
    request.onProgress({ receivedBytes: bytes, totalBytes: bytes });
  };
  transport.calls = calls;
  return transport;
}

const BLOCK_BAR = '█';
const BLOCK_EMPTY = '░';

test('19. the panel draws the install block while the bytes arrive, and the row comes back installed', async () => {
  const f = fixture();
  const ui = installHost([['\u001b[B', '\r', '\r', '\r'], ['\u001b', '\u001b']]);
  const transport = transportReporting(4096);
  const result = await run(f, { ui, registry: registry(), catalog: tinyCatalog(), transport });

  assert.equal(result.changed, true);
  assert.equal(transport.calls.length, 1);
  assert.equal(ui.mounts.length, 2, 'one mount during the install and one after it, never one per tick');

  const during = ui.frames.filter((frame) => frame.includes('↓ Tiny Model'));
  assert.ok(during.length > 0, 'the block is drawn while the bytes arrive, inside the same frame');
  const lines = during[0].split('\n');
  assert.equal(
    lines.some((line) => /^│ ↓ Tiny Model · 2048 B of 4096 B · 50% +│$/.test(line)),
    true,
    'the component, its bytes, the total and the percentage',
  );
  const bar = lines.find((line) => line.includes(BLOCK_BAR));
  assert.ok(bar !== undefined, 'and the bar under it');
  assert.equal([...bar].filter((char) => char === BLOCK_BAR).length, 12, '50% of 24 cells is filled');
  assert.equal([...bar].filter((char) => char === BLOCK_EMPTY).length, 12, 'and 12 are empty');
  assert.match(bar, / 50% +│$/, 'the bar line carries the same percentage');
  assert.equal(lines.filter((line) => line.includes(BLOCK_BAR)).length, 1, 'one bar line, never a second block');

  assert.equal(ui.frames.some((frame) => frame.includes('· verifying')), true, 'the digest phase the store really enters');
  assert.equal(ui.frames.some((frame) => frame.includes('· publishing')), true, 'and the phase that takes the entry\'s name');

  const after = ui.mounts[1].firstFrame;
  assert.equal(after.includes(BLOCK_BAR), false, 'the block is gone once the install ends');
  assert.equal(after.split('\n').some((line) => line.startsWith('│ ↓ ')), false, 'and so is its phase line');
  assert.match(after, /local · general · Tiny Model · installed · 4096 B on disk/, 'the row tells the truth');
  assert.deepEqual(texts(ui), ['Tiny Model is installed.']);
  assert.equal(ui.statuses[ui.statuses.length - 1].text, undefined, 'the footer status is cleared too');
  assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()).map((item) => item.id), ['tiny']);
});

test('19b. a failed install takes the block away and leaves the row missing', async () => {
  const f = fixture();
  const ui = installHost([['\u001b[B', '\r', '\r', '\r'], ['\u001b', '\u001b']]);
  await run(f, {
    ui,
    registry: registry(),
    catalog: tinyCatalog(),
    transport: async (request) => {
      request.onProgress({ receivedBytes: 1024, totalBytes: 4096 });
      throw new Error('the source went away');
    },
  });

  assert.equal(ui.frames.some((frame) => frame.includes('↓ Tiny Model')), true, 'the block was drawn');
  const after = ui.mounts[1].firstFrame;
  assert.equal(after.includes(BLOCK_BAR), false, 'the block is gone after the failure');
  assert.match(after, /local · general · Tiny Model · not installed · 4096 B/, 'the row still reads not installed');
  assert.deepEqual(texts(ui), ['The download did not finish, so nothing was installed.']);
  assert.equal(ui.notifications[0].level, 'error');
  assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()), []);
  assert.equal(fs.existsSync(path.join(f.modelsRoot, 'tiny.safetensors')), false);
});

test('19c. escape in the panel cancels the download, and the block goes with it', async () => {
  const f = fixture();
  const ui = installHost([['\u001b[B', '\r', '\r', '\r'], ['\u001b', '\u001b']]);
  const transport = async (request) => {
    request.onProgress({ receivedBytes: 2048, totalBytes: 4096 });
    await new Promise((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const running = run(f, { ui, registry: registry(), catalog: tinyCatalog(), transport });
  // Wait until the download is in flight, then press the one key that cancels it.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.mounts.length, 1, 'the panel the person is looking at is still the mounted one');
  assert.equal(ui.mounts[0].view.state.progress === null, false, 'its block shows the running download');
  ui.mounts[0].view.handleInput('\u001b');
  await running;

  assert.equal(ui.mounts[0].view.state.progress, null, 'the bar is cancelled with the download');
  const after = ui.mounts[1].firstFrame;
  assert.equal(after.includes(BLOCK_BAR), false, 'the block is gone after the cancel');
  assert.match(after, /local · general · Tiny Model · not installed · 4096 B/, 'the row still reads not installed');
  assert.deepEqual(texts(ui), ['The download was cancelled; nothing was installed.']);
  assert.equal(ui.notifications[0].level, undefined, 'a cancel is not an error');
  assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()), []);
});

test('19d. a progress tick reads no ground and no registry: one read per mount, none per tick', async () => {
  const f = fixture();
  fs.mkdirSync(f.modelsRoot, { recursive: true });
  const reg = registry({ statuses: { 'openai-codex': { configured: true, source: 'stored' } } });
  const modelReads = [];
  const modelsOf = reg.getModels.bind(reg);
  reg.getModels = (provider) => {
    modelReads.push(provider);
    return modelsOf(provider);
  };
  const reads = [];
  const ui = installHost([['\u001b[B', '\r', '\r', '\r'], ['\u001b', '\u001b']]);
  const transport = async (request) => {
    request.onProgress({ receivedBytes: 1024, totalBytes: 4096 });
    reads.push({ status: reg.statusReads.length, models: modelReads.length, mounts: ui.mounts.length });
    await new Promise((resolve) => setImmediate(resolve));
    request.onProgress({ receivedBytes: 2048, totalBytes: 4096 });
    reads.push({ status: reg.statusReads.length, models: modelReads.length, mounts: ui.mounts.length });
    fs.writeFileSync(request.target, Buffer.alloc(4096));
    request.onProgress({ receivedBytes: 4096, totalBytes: 4096 });
  };
  await run(f, { ui, registry: reg, catalog: tinyCatalog(), transport });

  assert.equal(reads.length, 2);
  assert.deepEqual(reads[1], reads[0], 'a redraw per tick reads nothing: the same status reads and the same model list');
  assert.equal(reads[0].mounts, 1, 'and the view is never remounted to show a tick');
  assert.ok(ui.frames.length > reads.length, 'the same mounted view repaints for each tick');
  assert.equal(ui.mounts.length, 2, 'the only other mount is the one after the install ends');
  assert.equal(reg.statusReads.length, reads[0].status * 2, 'each mount reads the roster once, and a tick adds none');
  assert.equal(modelReads.length, reads[0].models * 2, 'and each mount reads the model list once');
});

// --- 20. T1 (S1 — image-ux-fixes): the install confirmation is a page of the panel -------------

// The inner text of every framed line, trimmed: what a person reads inside the panel.
function pageRows(frame) {
  return frame.split('\n').map((line) => (line.startsWith('│') ? line.slice(2, -2).replace(/\s+$/, '') : line));
}

test('20. enter on a model that is not installed confirms inside the panel, never behind it', async () => {
  const f = fixture();
  // down to Local models, enter, down to the non-commercial entry, enter: the question, in the panel.
  const ui = installHost([['\u001b[B', '\r', '\u001b[B', '\r']]);
  const transport = transportWriting(8192);
  const running = run(f, { ui, registry: registry(), catalog: tinyCatalog(), transport });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(ui.mounts.length, 1, 'the panel the person is looking at is the one that asks');
  assert.equal(ui.mounts[0].view.state.screen, 'confirm', 'the confirmation replaces the list inside the same panel');
  assert.equal(ui.confirmCalls.length, 0, 'no host dialog is drawn behind the panel');

  const page = pageRows(strip(ui.mounts[0].view.render(100)));
  assert.match(page[0], /^╭─ Image generation · Install Tiny Non-Commercial\? /, 'the question is the panel title');
  for (const line of [
    'Download: 12288 B',
    'Base: Tiny Model · 4096 B downloaded with it',
    'File: tiny-nc.safetensors (8192 B)',
    'Memory: 8 GB of RAM (estimated, not a measured minimum)',
    'Format: safetensors',
    'Family: flux',
    'Focus: pixel art',
    'Licence: Tiny Research License (NON-COMMERCIAL)',
    'Commercial use: not allowed; this licence is NON-COMMERCIAL.',
    RUNTIME_LINE,
  ]) {
    assert.ok(page.includes(`  ${line}`), `the confirmation still states ${JSON.stringify(line)}`);
  }
  assert.equal(transport.calls.length, 0, 'nothing is downloaded before the question is answered');

  // escape leaves the question and returns to the list, still inside the same mounted panel.
  ui.mounts[0].view.handleInput('\u001b');
  assert.equal(ui.mounts[0].view.state.screen, 'local');
  assert.equal(
    pageRows(strip(ui.mounts[0].view.render(100))).some((row) => row.replace(/^▸ /, '').trim() === 'local · pixel art · Tiny Non-Commercial · not installed · 8192 B + base 4096 B'),
    true,
    'the list is back, on the row the question was asked about',
  );

  ui.mounts[0].view.handleInput('\u001b');
  ui.mounts[0].view.handleInput('\u001b');
  const result = await running;
  assert.equal(result.cancelled, true);
  assert.equal(result.changed, false);
  assert.equal(transport.calls.length, 0, 'a question nobody answered downloads nothing');
  assert.deepEqual(store.listInstalled(f.modelsRoot, tinyCatalog()), []);
});

// --- 16d. T2 (S2, S7 — image-ux-fixes): the model lives where the provider lives ----------------

test('16d. a model chosen for the project is written there with its thinking, and the panel repaints at once', async () => {
  const f = fixture(true);
  const ui = panelHost([['\r', 's'], ['\r', '\r'], ['\u001b', '\u001b']], ['gpt-6.1-terra', 'medium']);
  const result = await run(f, {
    ui,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: {
        'openai-codex': [
          { id: 'gpt-6-astra', type: 'chat' },
          {
            id: 'gpt-6.1-terra',
            type: 'chat',
            reasoning: true,
            thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null },
          },
        ],
      },
    }),
  });

  assert.deepEqual(readBlock(f.projectSettingsFile), { provider: 'codex', codexModel: 'gpt-6.1-terra', codexEffort: 'medium' },
    'the project document holds the provider and the model chosen for it, together with its thinking');
  assert.equal(fs.existsSync(f.settingsFile), false, 'the global document is written nothing');
  assert.equal(result.changed, true);

  assert.equal(ui.mounts.length, 3, 'entries, the panel after s, and the panel after the model pick: never one only after closing');
  const after = ui.mounts[2].firstFrame;
  const header = pageRows(after);
  assert.equal(header[1], 'provider: codex · project');
  assert.equal(header[2], 'model: gpt-6.1-terra · medium · project', 'the new model, its thinking and its own scope, at once');
  assert.equal(after.includes('Codex (ChatGPT subscription) · ready · current: gpt-6.1-terra · medium'), true,
    'the row of the provider states the model and its thinking too');
  assert.deepEqual(texts({ notifications: ui.notifications }), [
    "Image provider: codex · saved in Pi's project image settings.",
    "Image model: codex:gpt-6.1-terra · effort medium · saved in Pi's project image settings.",
  ]);
});

// --- 16e. T2 (S2 — image-ux-fixes): the document wins over Pi's own snapshot -------------------

test('16e. a project pick wins over the host settings snapshot on the very next frame', async () => {
  const f = fixture(true);
  // Pi's own merged view is a SNAPSHOT taken before the pick: it still names the old model, which is
  // exactly what the host keeps answering until the panel is closed and reopened.
  const stalePi = {
    getSettings: () => ({ [settings.NAMESPACE]: { provider: 'codex', codexModel: 'gpt-6-astra' } }),
  };
  const ui = panelHost([['\r', 's'], ['\r', '\r'], ['\u001b', '\u001b']], ['gpt-6-sol', 'high']);
  await run(f, {
    ui,
    pi: stalePi,
    registry: registry({
      statuses: { 'openai-codex': { configured: true, source: 'stored' } },
      chat: {
        'openai-codex': [
          { id: 'gpt-6-astra', type: 'chat', reasoning: false },
          { id: 'gpt-6-sol', type: 'chat', reasoning: true, thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null } },
        ],
      },
    }),
  });

  assert.deepEqual(readBlock(f.projectSettingsFile), { provider: 'codex', codexModel: 'gpt-6-sol', codexEffort: 'high' },
    'the project document holds what the pick just wrote');
  assert.equal(ui.mounts.length, 3, 'the panel is mounted again right after the model pick');
  const header = pageRows(ui.mounts[2].firstFrame);
  assert.equal(header[1], 'provider: codex · project');
  assert.equal(header[2], 'model: gpt-6-sol · high · project',
    'the frame after the pick shows the model the documents hold, not the host snapshot');
  assert.equal(ui.mounts[2].firstFrame.includes('Codex (ChatGPT subscription) · ready · current: gpt-6-sol · high'), true,
    'and so does the provider row of the same frame');
});

// --- 16f. T2 (S7 — image-ux-fixes): the model half names its own scope -------------------------

test('16f. the model half names the document that supplies the model actually in effect', async () => {
  // A global structured model beside a project legacy spelling: the merged read puts the structured
  // key in effect, so the suffix names the global document — not the one holding an older spelling.
  const mixed = fixture(true);
  fs.writeFileSync(mixed.settingsFile, `${JSON.stringify({ imageGeneration: { provider: 'codex', codexModel: 'gpt-6-sol' } })}\n`);
  fs.mkdirSync(path.join(mixed.project, '.pi'), { recursive: true });
  fs.writeFileSync(mixed.projectSettingsFile, `${JSON.stringify({ imageGeneration: { model: 'codex:gpt-6-astra' } })}\n`);
  const mixedUi = panelHost([['\u001b']]);
  await run(mixed, { ui: mixedUi, registry: codexReady() });
  const mixedHeader = pageRows(mixedUi.mounts[0].firstFrame);
  assert.equal(mixedHeader[1], 'provider: codex · project', 'the project document supplies the provider');
  assert.equal(mixedHeader[2], 'model: gpt-6-sol · global', 'and the global document supplies the model in effect');

  // The project's own structured model does supply it, so the suffix names the project.
  const project = fixture(true);
  fs.writeFileSync(project.settingsFile, `${JSON.stringify({ imageGeneration: { provider: 'codex', codexModel: 'gpt-6-sol' } })}\n`);
  fs.mkdirSync(path.join(project.project, '.pi'), { recursive: true });
  fs.writeFileSync(project.projectSettingsFile, `${JSON.stringify({ imageGeneration: { codexModel: 'gpt-6.1-terra' } })}\n`);
  const projectUi = panelHost([['\u001b']]);
  await run(project, { ui: projectUi, registry: codexReady() });
  const projectHeader = pageRows(projectUi.mounts[0].firstFrame);
  assert.equal(projectHeader[1], 'provider: codex · global', 'the global document supplies the provider here');
  assert.equal(projectHeader[2], 'model: gpt-6.1-terra · project', 'the project document supplies the model');

  // No document supplies a model, so the provider's own default carries no scope at all.
  const none = fixture();
  const noneUi = panelHost([['\u001b']]);
  await run(none, { ui: noneUi, registry: codexReady() });
  const noneHeader = pageRows(noneUi.mounts[0].firstFrame);
  assert.equal(noneHeader[1], 'provider: codex', 'a resolved provider carries no scope');
  assert.equal(noneHeader[2], 'model: gpt-6-astra', 'and neither does a default model no document names');
});

// --- 21. T3 (S4 — image-ux-fixes): the thinking level rides with the model ---------------------

// A codex model that reports the levels a person can pick, and the two cells that name a model.
function reportingCodex() {
  return registry({
    statuses: { 'openai-codex': { configured: true, source: 'stored' } },
    chat: {
      'openai-codex': [
        { id: 'gpt-6-astra', type: 'chat', reasoning: true, thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null } },
        { id: 'gpt-6-sol', type: 'chat', reasoning: true, thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null } },
      ],
    },
  });
}

test('21. the thinking level rides with the model in the provider row and in every model entry', async () => {
  const chosen = fixture();
  fs.writeFileSync(chosen.settingsFile, `${JSON.stringify({ imageGeneration: { codexModel: 'gpt-6-sol', codexEffort: 'high' } })}\n`);
  const chosenUi = picker({
    selects: ['External providers', (options) => options.find((line) => line.startsWith('Codex')), 'Cancel'],
  });
  await run(chosen, { ui: chosenUi, registry: reportingCodex() });

  assert.equal(
    chosenUi.selectCalls[1].options.find((line) => line.startsWith('Codex')),
    'Codex (ChatGPT subscription) · ready · current: gpt-6-sol · high',
    'the model in effect states the level chosen with it',
  );
  assert.deepEqual(chosenUi.selectCalls[2].options, ['gpt-6-astra · default', 'gpt-6-sol · current · high', 'Cancel'],
    'and so does its own entry in the model list, and only its own');

  // The provider's own default: the level is the one stored for that provider, and only because the
  // model reports it.
  const withDefault = fixture();
  fs.writeFileSync(withDefault.settingsFile, `${JSON.stringify({ imageGeneration: { codexEffort: 'medium' } })}\n`);
  const withDefaultUi = picker({ selects: ['External providers', 'Cancel'] });
  await run(withDefault, { ui: withDefaultUi, registry: reportingCodex() });
  assert.equal(
    withDefaultUi.selectCalls[1].options.find((line) => line.startsWith('Codex')),
    'Codex (ChatGPT subscription) · ready · default: gpt-6-astra · medium',
    'the default cell states the thinking too',
  );

  // A model that reports no levels shows no level, and a level it does not report is not shown for it.
  const silent = fixture();
  fs.writeFileSync(silent.settingsFile, `${JSON.stringify({ imageGeneration: { openaiModel: 'gpt-image-1', openaiEffort: 'high' } })}\n`);
  const silentUi = picker({
    selects: ['External providers', (options) => options.find((line) => line.startsWith('OpenAI')), 'Cancel'],
  });
  await run(silent, {
    ui: silentUi,
    registry: registry({ statuses: { openai: { configured: true, source: 'environment' } } }),
  });
  assert.equal(
    silentUi.selectCalls[1].options.find((line) => line.startsWith('OpenAI')),
    'OpenAI · ready · current: gpt-image-1',
    'a model with no thinking level keeps today\'s exact cell',
  );
  for (const option of silentUi.selectCalls[2].options) {
    assert.equal(/ · (?:off|minimal|low|medium|high|xhigh|max)$/.test(option), false, `the entry ${JSON.stringify(option)} states no level`);
  }
});

// --- 21b. T3 (S4 — image-ux-fixes): a level the routed model does not report is not kept --------

test('21b. a pick of a model that reports no levels leaves no stale level behind', async () => {
  const f = fixture();
  // A model that reports a level, and one that reports none.
  const levels = registry({
    statuses: { 'openai-codex': { configured: true, source: 'stored' } },
    chat: {
      'openai-codex': [
        { id: 'gpt-6.1-terra', type: 'chat', reasoning: true, thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null } },
        { id: 'gpt-6-astra', type: 'chat', reasoning: false },
      ],
    },
  });
  const first = picker({ selects: ['External providers', (options) => options.find((line) => line.startsWith('Codex')), 'gpt-6.1-terra', 'medium'] });
  await run(f, { ui: first, registry: levels });
  assert.deepEqual(readBlock(f.settingsFile), { codexModel: 'gpt-6.1-terra', codexEffort: 'medium' }, 'the level is stored with the model that reports it');

  // The next pick is a model that reports none: the level stored for the old one must not survive it,
  // and the frame after the pick must state no level at all.
  const ui = panelHost([['\r', '\r'], ['\u001b', '\u001b']], ['gpt-6-astra · default', 'default']);
  await run(f, { ui, registry: levels });
  assert.deepEqual(readBlock(f.settingsFile), { codexModel: 'gpt-6-astra' },
    'the document keeps the model and no level for it');
  assert.equal(ui.mounts.length, 2, 'the panel is mounted again right after the model pick');
  const header = pageRows(ui.mounts[1].firstFrame);
  assert.equal(header[2], 'model: gpt-6-astra · global', 'the model that reports no level carries none');
  assert.equal(ui.mounts[1].firstFrame.includes('Codex (ChatGPT subscription) · ready · current: gpt-6-astra'), true,
    'and the provider row states exactly the model');
});

// --- 9e. S9 (image-ux-fixes): one run per focus, the dominant one first ------------------------

test('9e. the local list keeps every focus in one run, the dominant focus first', async () => {
  const f = fixture();
  const ui = picker({ selects: ['Local models', 'Cancel'] });
  await run(f, { ui, registry: registry(), catalog: catalog.LOCAL_MODELS });

  const rows = ui.selectCalls[1].options.filter((line) => line.startsWith('local · '));
  assert.deepEqual(rows, [
    'local · general · Stable Diffusion 1.5 · not installed · 4.27 GB',
    'local · general · SDXL Base 1.0 · not installed · 6.94 GB',
    'local · general · Z-Image-Turbo (GGUF Q4_0) · not installed · 6.52 GB',
    'local · pixel art · Pixel Art XL (SDXL + LoRA) · not installed · 170.5 MB + base 6.94 GB',
  ], 'the three general models as one run, then the pixel art row, catalog order inside each run');
});
