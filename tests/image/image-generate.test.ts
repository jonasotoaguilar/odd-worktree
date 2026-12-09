'use strict';
// image-generation T3 (S1-S4): the ONE image tool, exercised through the public
// boundary a caller sees — its declared schema, `execute`, the result it answers
// and the files it leaves on disk. The login and the subscription request are
// INJECTED seams: this suite never reaches Pi's provider registry, a credential
// file or the network. The one cross-boundary block at the end runs the REAL
// resolver and transport with the registry and `fetch` faked, so the shipped wiring
// is pinned without touching either.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TOOL = require('../../lib/image-generation/tool.ts');
const TOOL_FILE = require.resolve('../../lib/image-generation/tool.ts');
const AUTH = require('../../lib/image-generation/auth.ts');
const PROVIDERS = require('../../lib/image-generation/providers/index.ts');
const SELECTION = require('../../lib/image-generation/selection.ts');
const { loadExtension, defaultShellApi, expectedAgentTools, SHELL_SLOT } = require('../fixtures/load-extension.ts');
const { assertSameText, assertTextMatches, assertTextOmits } = require('../_support/redaction.ts');

const scratch = [];
function scratchRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-test-'));
  scratch.push(dir);
  return dir;
}

const savedSlot = globalThis[SHELL_SLOT];
after(() => {
  for (const dir of scratch) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS temp directory cleans what it cannot */ }
  }
  if (savedSlot === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = savedSlot;
});

// The complete 1x1 PNG the corrected transport returns: signature, IHDR, IDAT and
// IEND with real CRCs. The fixture is a real image, never "signature plus text" —
// the tool accepts only bytes that could be read as one, and this is what proves
// the path end to end. Cases that need other dimensions patch the IHDR the tool
// itself reads; nothing here re-encodes or decodes an image.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function pngBytes(width = 1, height = 1) {
  const bytes = Buffer.from(PNG_1X1);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

// T7: the destination is Pi's own generated-images directory under the agent dir,
// scoped by session. `SESSION_ID` is the id the fake host reports, so a test can name
// the exact directory a saved image must land in without reading the tool's internals.
const SESSION_ID = 'session-1';
const generatedRoot = (agentRoot) => path.join(agentRoot, 'generated-images');
const sessionDir = (agentRoot, sessionId = SESSION_ID) => path.join(generatedRoot(agentRoot), sessionId);

/** What a directory holds, and nothing when it does not exist yet: `[]` means nothing was created. */
const createdIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

// S5: whether a draft is really ignored is git's own answer, so these cases run git in a repository
// git made and ask it about the path the call saved. A machine without git skips them rather than
// answering from the tool's own reading of the file, which is the reading under test.
const GIT = process.env.GIT || 'git';
const gitProbe = spawnSync(GIT, ['--version'], { encoding: 'utf8' });
const GIT_SKIP = gitProbe.error ? `${GIT} is not available: ${gitProbe.error.message}` : false;

/** A scratch repository git really initialised. */
function gitRepository() {
  const dir = scratchRoot();
  const init = spawnSync(GIT, ['init', '--quiet', dir], { encoding: 'utf8' });
  assert.equal(init.status, 0, `git init failed: ${init.stderr}`);
  return dir;
}

/** git's own answer for one saved path: true when `git check-ignore` says it is ignored. */
function gitIgnores(repo, file) {
  const check = spawnSync(GIT, ['check-ignore', '--quiet', path.relative(repo, file)], { cwd: repo, encoding: 'utf8' });
  assert.ok(check.status === 0 || check.status === 1, `git check-ignore answered neither way: ${check.status} ${check.stderr}`);
  return check.status === 0;
}

/** The shortest WebP header the tool accepts, for a draft whose extension a png-only rule misses. */
function webpImage() {
  const bytes = Buffer.alloc(24);
  bytes.write('RIFF', 0, 'latin1');
  bytes.writeUInt32LE(16, 4);
  bytes.write('WEBP', 8, 'latin1');
  bytes.write('VP8 ', 12, 'latin1');
  return bytes;
}

// The three destination sentences, verbatim: what the answer says about where the original
// lives decides whether a person can find the file again, so each one is pinned here.
const DEFAULT_SAVED_LINE = "The original is saved at that path and is never overwritten. It lives in Pi's generated-images directory, in this session's own folder; pass `saveDir` to save it somewhere else.";
const CALL_DIR_SAVED_LINE = 'The original is saved at that path and is never overwritten. It lives in the directory this call named in `saveDir`.';
const SHARED_SCOPE_SAVED_LINE = "The original is saved at that path and is never overwritten. Pi reported no session id, so it lives in Pi's generated-images directory under one shared folder; pass `saveDir` to save it somewhere else.";

// S32: the two ids whose only credential is an OAuth login. Pi's status read never says `oauth`;
// `isUsingOAuth` does, and this is the fixed rule a host without that function falls back to.
const OAUTH_ONLY_IDS = Object.freeze(['codex-images', 'openai-codex']);

/** The OAuth answer a double gives: an explicit map first, then the fixed rule per provider kind. */
function usesOAuth(oauth = {}) {
  return (model) => (Object.prototype.hasOwnProperty.call(oauth, model.provider)
    ? oauth[model.provider]
    : OAUTH_ONLY_IDS.includes(model.provider));
}

/** The host context a real Pi call carries: a cwd, the session manager the tool asks for its scope,
 *  and Pi's registry. T26 (S15) resolves the provider from that registry's LOCAL readiness, so the
 *  subscription login is reported ready here: a call with no registry has no provider at all. */
function codexRegistry(extra = {}) {
  return {
    // S32: a STORED credential, configured, and the separate OAuth answer that makes it a login.
    getProviderAuthStatus: (provider) => (provider === 'openai-codex' ? { configured: true, source: 'stored' } : {}),
    isUsingOAuth: usesOAuth(),
    ...extra,
  };
}

function sessionCtx(sessionId = SESSION_ID, cwd = process.cwd()) {
  return { cwd, sessionManager: { getSessionId: () => sessionId }, modelRegistry: codexRegistry() };
}

/**
 * Build the tool with every seam a caller may inject, and record what the seams
 * observed. `overrides` replaces any single seam, so one test changes one edge.
 * `agentRoot` is the agent directory the host reports through `PI_CODING_AGENT_DIR`:
 * every fixture is a scratch directory under the OS temp area, never the real home.
 */
function makeTool(overrides: any = {}) {
  const agentRoot = overrides.agentRoot ?? scratchRoot();
  const env = overrides.env ?? { PI_CODING_AGENT_DIR: agentRoot };
  const seen = { auth: 0, request: 0, prompts: [], payloads: [], stages: [] };
  const seams = {
    env,
    resolveAuth: async () => {
      seen.auth += 1;
      return { accessToken: 'token-value', accountId: 'acct_1' };
    },
    requestImage: async (request) => {
      seen.request += 1;
      seen.prompts.push(request.prompt);
      seen.payloads.push(request);
      seen.stages.push(typeof request.onStage);
      return { bytes: pngBytes() };
    },
  };
  const { agentRoot: _root, ...rest } = overrides;
  Object.assign(seams, rest);
  const tool = TOOL.createImageGenerateTool(seams);
  return { tool, seen, agentRoot, env, seams };
}

function run(tool, params, options: any = {}) {
  const ctx = options.ctx ?? sessionCtx();
  return tool.execute('call-1', params, options.signal, options.onUpdate, ctx);
}

const textOf = (result) => result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');

// image-generation T26 (S15, S16): there is no model enum any more. The provider is resolved from
// Pi's own settings document (`provider`, plus one model per provider) and Pi's local readiness, so
// these cases write that document in their own scratch agent directory: the public boundary the tool
// reads, with no seam invented for it.
function writeImageSettings(agentRoot, block) {
  fs.mkdirSync(agentRoot, { recursive: true });
  fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: block })}\n`);
}

/** The image settings block the tool just persisted, read back from Pi's own scratch document. */
function storedBlock(agentRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8')).imageGeneration ?? {};
  } catch {
    return {};
  }
}

// Pi's provider registry, faked at the one boundary the tool may read for readiness: the LOCAL
// status. `getProviderAuth` and `generateImages` throw, so a suite that reaches them fails loudly.
function statusRegistry(statuses = {}, oauth = {}) {
  const asked = [];
  return {
    asked,
    getProviderAuthStatus(provider) {
      asked.push(provider);
      return statuses[provider] ?? {};
    },
    isUsingOAuth: usesOAuth(oauth),
    getProviderAuth() {
      throw new Error('a status read must never resolve a credential');
    },
    generateImages() {
      throw new Error('a not-ready provider must never generate');
    },
  };
}

// A JSON answer in the shape both image wires read: a status, `ok` and the body text.
function jsonAnswer(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), body: { cancel: () => {} } };
}

describe('the image tool declares one fixed surface', () => {
  test('its name, label and description say the provider is the one selected in /image-generation', () => {
    const { tool } = makeTool();
    assert.equal(tool.name, 'image_generate');
    assert.equal(tool.label, 'Image Generate');
    assert.match(tool.description, /image-generation/, 'the description names the command the provider comes from');
    assert.match(tool.description, /cannot choose a provider or a model/, 'and says a call cannot pick one');
    assert.equal(/chatgpt-subscription/.test(tool.description), false, 'the old enum value is not advertised');
    assert.match(tool.description, /\/login codex-images/, 'the description names the image login Pi offers');
    assert.match(tool.description, /\/login openai-codex/, 'and the account login it falls back to');
    assert.ok(
      tool.description.indexOf('/login codex-images') < tool.description.indexOf('/login openai-codex'),
      'the preferred login first, the fallback second',
    );
    assert.equal(
      /codex-images|openai-codex/.test(tool.description.replaceAll('/login codex-images', '').replaceAll('/login openai-codex', '')),
      false,
      'and neither id appears outside its own remedy',
    );
    assert.equal(tool.prepareArguments, undefined, 'no compatibility shim: the schema is the input');
  });

  test('the schema takes a prompt, a save directory, the two output options, the references and the two local-only options — and no model', () => {
    const { tool } = makeTool();
    const params = tool.parameters;
    assert.equal(params.type, 'object');
    assert.deepEqual(Object.keys(params.properties).sort(), ['background', 'outputFormat', 'prompt', 'referencedImagePaths', 'saveDir', 'seed', 'size']);
    assert.equal(params.properties.model, undefined, 'S16: the tool has no model parameter and no enum');
    assert.deepEqual(params.required, ['prompt'], 'the prompt is required; the save directory is not');
    assert.equal(params.properties.prompt.type, 'string');
    assert.equal(params.properties.prompt.maxLength, 32000);
    assert.equal(params.properties.saveDir.type, 'string', 'the per-call output directory is one optional string');
    assert.equal(params.properties.saveDir.optional, true);
    assert.match(params.properties.saveDir.description, /generated-images/, 'it says what it overrides');
    // T32 (S30): the two output options, each naming what it overrides and what it cannot do.
    assert.deepEqual(params.properties.background.enum, ['transparent', 'opaque', 'auto']);
    assert.equal(params.properties.background.optional, true);
    assert.match(params.properties.background.description, /overriding the `background` stored/, 'it says it overrides the stored value');
    assert.match(params.properties.background.description, /key_to_alpha\.py/, 'and names the remedy for a route without native alpha');
    assert.deepEqual(params.properties.outputFormat.enum, ['png', 'jpeg', 'webp']);
    assert.equal(params.properties.outputFormat.optional, true);
    assert.match(params.properties.outputFormat.description, /overriding the `outputFormat` stored/);
    // References: always declared, because the schema is fixed at registration; the route decides per call.
    assert.equal(params.properties.referencedImagePaths.type, 'array');
    assert.deepEqual(params.properties.referencedImagePaths.items, { type: 'string' });
    assert.equal(params.properties.referencedImagePaths.maxItems, 5);
    assert.equal(params.properties.referencedImagePaths.optional, true);
    assert.match(params.properties.referencedImagePaths.description, /only some providers/i, 'it says not every provider reads them');
    assert.match(params.properties.referencedImagePaths.description, /refuse|refused/i, 'and that a provider that cannot refuses before sending');
    assert.equal(params.additionalProperties, false, 'no parameter besides those eight is accepted');
  });

  test('it registers through one call and never takes a per-turn hook', () => {
    const calls = [];
    const host = { registerTool: (tool) => calls.push(tool) };
    assert.equal(TOOL.registerImageGenerateTool(host), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'image_generate');
    assert.deepEqual(Object.keys(host), ['registerTool'], 'nothing else is asked of the host');
    assert.equal(TOOL.registerImageGenerateTool({}), false, 'a host with no tool registry answers false, never throws');
    assert.equal(TOOL.registerImageGenerateTool(undefined), false);
  });
});

describe('the provider is the one /image-generation selected, resolved on the call', () => {
  const NO_PROVIDER = 'image_generate has no image provider configured: connect one with /login or add an API key in Pi, or install a local model with /image-generation. Nothing was sent.';

  test('nothing configured is the no-provider sentence, and nothing is opened or sent', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({ agentRoot });
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => SESSION_ID } };
    const result = await run(tool, { prompt: 'a red fox' }, { ctx });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), NO_PROVIDER);
    assert.equal(seen.auth, 0, 'no login is resolved');
    assert.equal(seen.request, 0, 'and nothing is dispatched');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'no directory is opened');
  });

  test('the freshly resolved provider is persisted, once', async () => {
    const agentRoot = scratchRoot();
    const { tool } = makeTool({ agentRoot });
    const first = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(first.isError, true, textOf(first));
    assert.deepEqual(storedBlock(agentRoot), { provider: 'codex' }, "the resolved provider is written to Pi's document");
    const written = fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8');
    const second = await run(tool, { prompt: 'a blue fox' });
    assert.notEqual(second.isError, true, textOf(second));
    assert.equal(fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8'), written, 'a call that resolves the same provider writes nothing');
  });

  test('a host-merged block still decides when neither document holds a provider, and is not rewritten', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({
      agentRoot,
      pi: { getSettings: () => ({ imageGeneration: { provider: 'codex', codexModel: 'gpt-6.2-sol' } }) },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'codex:gpt-6.2-sol', 'the host\'s own merged view is the stored selection');
    assert.equal(seen.request, 1);
    assert.equal(fs.existsSync(path.join(agentRoot, 'settings.json')), false, 'and nothing is written for it');
  });

  // S2 (image-ux-fixes): `/image-generation` writes Pi's own documents, so a document WINS for every
  // key it holds — the host's merged snapshot would otherwise keep answering the pre-pick value.
  test('S2: a model the picker just wrote is the model a call sends, whatever the host snapshot says', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'codex', codexModel: 'gpt-6-astra' });
    const { tool, seen } = makeTool({
      agentRoot,
      // The host's own merged view, read before the pick: it still names the model it replaced.
      pi: { getSettings: () => ({ imageGeneration: { provider: 'codex', codexModel: 'gpt-6.2-sol' } }) },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.payloads[0].model, 'gpt-6-astra', 'the wire is asked for the model the document holds');
    assert.equal(result.details.model, 'codex:gpt-6-astra');
  });

  test('a stored provider that is still ready is kept, and a better-ranked one that is ready never takes over', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'google' });
    const sent = [];
    const { tool, seen } = makeTool({
      agentRoot,
      fetchImpl: async (url, init) => {
        sent.push({ url, init });
        return jsonAnswer(200, { generatedImages: [{ image: { imageBytes: pngBytes().toString('base64'), mimeType: 'image/png' } }] });
      },
    });
    // codex outranks google and is ready too: the stored provider still decides.
    const registry = {
      getProviderAuthStatus: (provider) => (provider === 'openai-codex' || provider === 'google'
        ? { configured: true, source: 'stored' }
        : {}),
      isUsingOAuth: usesOAuth(),
      getProviderAuth: async () => ({ source: 'GOOGLE_API_KEY', auth: { apiKey: 'synthetic-google-key' } }),
    };
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /generativelanguage/, 'the stored provider is the one dispatched');
    assert.equal(result.details.model, 'google:gemini-2.5-flash-image', 'with its own default model');
    assert.equal(seen.auth, 0, 'the subscription login is not read');
    assert.deepEqual(storedBlock(agentRoot), { provider: 'google' }, 'nothing was rewritten');
  });

  test('a stored provider that stopped being ready is replaced by the first ready external, in roster order', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai', openaiModel: 'gpt-image-1' });
    const { tool, seen } = makeTool({ agentRoot });
    // openai lost its key; codex and google are both ready, and codex comes first.
    const registry = statusRegistry({ 'openai-codex': { configured: true, source: 'stored' }, google: { configured: true, source: 'environment' } });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'codex:gpt-6-astra', 'codex is first in the roster');
    assert.equal(seen.request, 1, 'and the subscription transport is what ran');
    assert.equal(storedBlock(agentRoot).provider, 'codex', 'the replacement is persisted');
    assert.equal(storedBlock(agentRoot).openaiModel, 'gpt-image-1', "the other provider's model is kept");
  });

  test('a provider that loses its key between the resolution and the dispatch is refused with its status, and never swapped', async () => {
    // S20 (b): the resolution reads the status once and the dispatch reads it again, so a key that
    // disappears in that window is the selected provider losing its key, in the roster's own words.
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai' });
    const reads = [];
    const registry = {
      getProviderAuthStatus(provider) {
        reads.push(provider);
        if (provider !== 'openai') return {};
        return reads.filter((id) => id === 'openai').length === 1
          ? { configured: true, source: 'environment' }
          : { configured: false, source: 'stored' };
      },
    };
    let sent = 0;
    const { tool, seen } = makeTool({ agentRoot, fetchImpl: async () => { sent += 1; return jsonAnswer(200, { data: [] }); } });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), "The selected image provider openai has no key; add Pi's openai API key and retry. Nothing was sent.");
    assert.equal(sent, 0, 'not one byte leaves the process');
    assert.equal(seen.auth, 0, 'no other credential is resolved');
    assert.equal(seen.request, 0, 'and nothing is sent on another transport');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'no directory is opened for a provider that is not ready');
    assert.deepEqual(result.details, {});
  });

/** S32: the picker row, the `d` check and the tool must read ONE credential fact. The row and the
 *  two header lines come from `providers`, `canSelect` and the resolver from `selection`, and the
 *  tool from the same reader one call later; a registry Pi could really answer must give the same
 *  verdict in all three, or the person sees `no login` for a provider the tool would have used. */
describe('the picker, canSelect and the tool agree because they share one reader', () => {
  const registries = [
    {
      name: 'the image login is stored and is an OAuth login',
      registry: {
        getProviderAuthStatus: (id) => (id === 'codex-images' ? { configured: true, source: 'stored' } : {}),
        isUsingOAuth: (model) => model.provider === 'codex-images',
      },
      dispatches: 'codex:',
    },
    {
      name: 'a key lives in Pi models.json',
      registry: {
        getProviderAuthStatus: (id) => (id === 'openai' ? { configured: true, source: 'models_json_key' } : {}),
        isUsingOAuth: () => false,
        getProviderAuth: async () => ({ source: 'models.json', auth: { apiKey: 'synthetic-key' } }),
      },
      dispatches: 'openai:',
    },
    {
      name: 'the only credential is the plan-sharing OAuth login',
      registry: {
        getProviderAuthStatus: (id) => (id === 'openai' ? { configured: true, source: 'stored' } : {}),
        isUsingOAuth: () => true,
      },
      dispatches: '',
    },
  ];

  for (const entry of registries) {
    test(entry.name, async () => {
      const roster = PROVIDERS.buildRoster({ registry: entry.registry });
      const externals = SELECTION.externalReadiness(entry.registry);
      assert.deepEqual(
        externals.map((candidate) => candidate.status),
        [
          PROVIDERS.subscriptionStatus(entry.registry),
          ...roster.map((candidate) => candidate.status),
        ],
        'the picker row, the header and the resolver read the same status, in roster order',
      );
      for (const external of externals) {
        assert.equal(
          SELECTION.canSelect(external.id, { registry: entry.registry }).ok,
          external.status === PROVIDERS.STATUS.READY,
          `${external.id} is selectable exactly when it is ready`,
        );
      }

      const agentRoot = scratchRoot();
      const { tool } = makeTool({
        agentRoot,
        fetchImpl: async () => jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] }),
      });
      const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: entry.registry } });
      if (entry.dispatches === '') {
        assert.equal(result.isError, true, 'nothing is ready, so the tool refuses');
        assertSameText(textOf(result), "image_generate has no image provider configured: connect one with /login or add an API key in Pi, or install a local model with /image-generation. Nothing was sent.");
        assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'and opens no directory');
        return;
      }
      assert.notEqual(result.isError, true, textOf(result));
      assert.equal(result.details.model.startsWith(entry.dispatches), true, `dispatched through ${entry.dispatches}`);
    });
  }
});

  // S31a: the two scopes. `d` stores the global default and `s` the project one, and the project
  // value wins for generation while it is ready; the documents are Pi's own, so these cases write
  // both and read them back at that boundary.
  const projectSettings = (project) => path.join(project, '.pi', 'settings.json');
  const readProjectBlock = (project) => {
    try {
      return JSON.parse(fs.readFileSync(projectSettings(project), 'utf8')).imageGeneration ?? {};
    } catch {
      return null;
    }
  };
  const trustedCtx = (project, registry) => ({ ...sessionCtx(SESSION_ID, project), isProjectTrusted: () => true, modelRegistry: registry });

  test('S31a: a ready project provider wins over a ready global one, and nothing is rewritten', async () => {
    const agentRoot = scratchRoot();
    const project = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'google', googleModel: 'gemini-2.5-flash-image' });
    writeImageSettings(path.join(project, '.pi'), { provider: 'codex' });
    const globalBefore = fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8');
    const projectBefore = fs.readFileSync(projectSettings(project), 'utf8');
    const { tool, seen } = makeTool({ agentRoot });
    // Both are ready, so only the scope decides.
    const registry = statusRegistry({ 'openai-codex': { configured: true, source: 'stored' }, google: { configured: true, source: 'environment' } });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: trustedCtx(project, registry) });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'codex:gpt-6-astra', 'the project provider is the one dispatched');
    assert.equal(seen.request, 1, 'the subscription transport ran');
    assert.equal(fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8'), globalBefore, 'the global document is untouched');
    assert.equal(fs.readFileSync(projectSettings(project), 'utf8'), projectBefore, 'and so is the project one');
  });

  test('S31a: a project provider that is not ready falls back to the global one, and the project is what is repaired', async () => {
    const agentRoot = scratchRoot();
    const project = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'codex', codexModel: 'gpt-6.2-sol' });
    writeImageSettings(path.join(project, '.pi'), { provider: 'openai', openaiModel: 'gpt-image-1' });
    const globalBefore = fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8');
    const { tool, seen } = makeTool({ agentRoot });
    const registry = statusRegistry({ 'openai-codex': { configured: true, source: 'stored' }, openai: { configured: false, source: 'stored' } });
    const ctx = trustedCtx(project, registry);
    const result = await run(tool, { prompt: 'a red fox' }, { ctx });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'codex:gpt-6.2-sol', 'the global provider is what generated');
    assert.equal(seen.request, 1, 'the subscription transport ran');
    assert.deepEqual(readProjectBlock(project), { provider: 'codex', openaiModel: 'gpt-image-1' },
      'the dead project value was replaced in place, and its other keys are kept');
    assert.equal(fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8'), globalBefore, 'the global document is byte-identical');

    // The repair is one write: the next call resolves the same provider and writes nothing again.
    const afterFirst = fs.readFileSync(projectSettings(project), 'utf8');
    const second = await run(tool, { prompt: 'a blue fox' }, { ctx });
    assert.notEqual(second.isError, true, textOf(second));
    assert.equal(fs.readFileSync(projectSettings(project), 'utf8'), afterFirst, 'a call that agrees with the document writes nothing');
  });

  test('S31a: with nothing in the project, a dead global value is replaced in the global document', async () => {
    const agentRoot = scratchRoot();
    const project = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai', openaiModel: 'gpt-image-1' });
    const { tool } = makeTool({ agentRoot });
    const registry = statusRegistry({ 'openai-codex': { configured: true, source: 'stored' }, openai: { configured: false, source: 'stored' } });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: trustedCtx(project, registry) });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'codex:gpt-6-astra');
    assert.deepEqual(storedBlock(agentRoot), { provider: 'codex', openaiModel: 'gpt-image-1' }, 'the global value was replaced in place');
    assert.equal(fs.existsSync(projectSettings(project)), false, 'and no project document was created for it');
  });

  test('S31a: a project document that cannot be written does not block generation', async () => {
    const agentRoot = scratchRoot();
    const project = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'codex' });
    // Trusted, but the project's settings path is a directory, so the repair write cannot happen.
    fs.mkdirSync(path.join(project, '.pi', 'settings.json'), { recursive: true });
    const { tool, seen } = makeTool({ agentRoot });
    const registry = statusRegistry({ 'openai-codex': { configured: true, source: 'stored' }, openai: { configured: false, source: 'stored' } });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: trustedCtx(project, registry) });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.request, 1, 'the image was still generated');
    assert.equal(result.details.model, 'codex:gpt-6-astra');
    assert.deepEqual(storedBlock(agentRoot), { provider: 'codex' },
      'the global document is as it was');
  });

  test('a settings document that cannot be written does not block generation', async () => {
    const agentRoot = scratchRoot();
    fs.mkdirSync(agentRoot, { recursive: true });
    fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: 7 })}\n`);
    const { tool, seen } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.request, 1, 'the image is still generated');
    assert.equal(storedBlock(agentRoot), 7, 'and the document it could not splice is untouched');
  });
});

describe('a selected model is dispatched through the roster', () => {
  const PI_KEY = 'synthetic-provider-key-that-must-never-be-printed';
  const OPENROUTER_MODELS = [
    { provider: 'openrouter', id: 'black-forest-labs/flux.2-pro', name: 'FLUX 2 Pro', type: 'image', input: ['text', 'image'] },
  ];

  // The registry a READY provider answers from: the local status, Pi's own key, and — for
  // openrouter only — Pi's image catalog and its own generation call.
  function readyRegistry({ statuses, auths = {}, models = [], generated = [], oauth = {} }: any = {}) {
    const calls = { auth: [], generateImages: [] };
    return {
      calls,
      getProviderAuthStatus: (provider) => statuses[provider] ?? {},
      isUsingOAuth: usesOAuth(oauth),
      getProviderAuth: async (provider) => {
        calls.auth.push(provider);
        return auths[provider] ?? { source: 'OPENAI_API_KEY', auth: { apiKey: PI_KEY } };
      },
      getModelsOfType: (type) => (type === 'image' ? models : []),
      generateImages: async (model, request, options) => {
        calls.generateImages.push({ model, request, options });
        return { stopReason: 'stop', output: generated };
      },
    };
  }

  test('a stored openai provider is sent once over the openai wire, with Pi\'s own key', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai', openaiModel: 'gpt-image-1' });
    const registry = readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } });
    const sent = [];
    const { tool, seen } = makeTool({
      agentRoot,
      resolveAuth: () => {
        throw new Error('the subscription login must not be read for a provider model');
      },
      fetchImpl: async (url, init) => {
        sent.push({ url, init });
        return jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] });
      },
    });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(sent.length, 1, 'one request, and only over the openai wire');
    assert.equal(sent[0].url, 'https://api.openai.com/v1/images/generations');
    assert.equal(sent[0].init.headers.authorization === `Bearer ${PI_KEY}`, true, 'the key is the one Pi resolves');
    assert.equal(JSON.parse(sent[0].init.body).model, 'gpt-image-1', 'the stored model is the one sent');
    assert.equal(JSON.parse(sent[0].init.body).prompt, 'a red fox', 'the prompt travels verbatim');
    assert.equal(seen.auth, 0, 'the subscription login is never resolved');
    assert.equal(seen.request, 0, 'and the subscription transport is never used');
    assert.equal(result.content[1].type, 'image');
    assert.equal(result.content[1].mimeType, 'image/png');
    assert.deepEqual(fs.readFileSync(result.details.path), pngBytes(), 'the original saved is what the provider returned');
    assert.equal(path.dirname(result.details.path), sessionDir(agentRoot), 'the destination is unchanged');
    assert.equal(result.details.model, 'openai:gpt-image-1');
    assertTextMatches(textOf(result), /^image_generate · openai:gpt-image-1 · image\/png · \d+ bytes/);
    assert.ok(textOf(result).includes(DEFAULT_SAVED_LINE), 'the saved-destination sentence is unchanged');
    assert.equal(textOf(result).includes(PI_KEY), false, 'the key never reaches the answer');
    assert.deepEqual(registry.calls.auth, ['openai'], 'Pi resolves exactly the key of the named provider');
  });

  // S10 (image-ux-fixes): no thinking level is stored, read or printed — the request body never
  // carried one. A document that still holds a level, and a host that still reports levels for the
  // routed model, change nothing: the answer states the model alone, and the unknown key survives the
  // call exactly as its owner left it.
  test('S10: a stored level is neither read nor printed, and the result line states the model alone', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'codex', codexModel: 'gpt-6-astra', codexEffort: 'medium' });
    const { tool, seen } = makeTool({ agentRoot });
    const modelRegistry = {
      getProviderAuthStatus: (provider) => (provider === 'openai-codex' ? { configured: true, source: 'stored' } : {}),
      isUsingOAuth: usesOAuth(),
      getModels: (provider) => (provider === 'openai-codex'
        ? [{ id: 'gpt-6-astra', type: 'chat', reasoning: true, thinkingLevelMap: { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: null } }]
        : []),
    };
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry } });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.request, 1, 'the subscription transport ran');
    assert.equal(result.details.model, 'codex:gpt-6-astra');
    assertTextMatches(textOf(result), /^image_generate · codex:gpt-6-astra · image\/png · \d+ bytes$/m,
      'the model, the format and the size, and nothing between the model and the format');
    assert.deepEqual(storedBlock(agentRoot), { provider: 'codex', codexModel: 'gpt-6-astra', codexEffort: 'medium' },
      'the key this build does not know is neither read nor deleted');
  });

  // A model that reports no thinking level has none stored, so its line is byte for byte the line
  // this tool has always answered.
  test('S4: a model with no thinking level keeps today\'s exact result line', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai', openaiModel: 'gpt-image-1' });
    const modelRegistry = readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } });
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async () => jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] }),
    });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry } });
    assert.notEqual(result.isError, true, textOf(result));
    assertTextMatches(textOf(result), /^image_generate · openai:gpt-image-1 · image\/png · \d+ bytes$/m,
      'no thinking field appears for a model that reports none');
  });

  test('a stored google provider is sent over the Gemini wire', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'google', googleModel: 'gemini-2.5-flash-image' });
    const registry = readyRegistry({ statuses: { google: { configured: true, source: 'environment' } } });
    const sent = [];
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async (url, init) => {
        sent.push({ url, init });
        return jsonAnswer(200, { generatedImages: [{ image: { imageBytes: pngBytes().toString('base64'), mimeType: 'image/png' } }] });
      },
    });
    const result = await run(tool, { prompt: 'a blue fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateImages');
    assert.equal(sent[0].init.headers['x-goog-api-key'] === PI_KEY, true, 'the Google key is the one Pi resolves');
    assert.equal(result.details.model, 'google:gemini-2.5-flash-image');
    assert.deepEqual(fs.readFileSync(result.details.path), pngBytes());
  });

  test('a stored openrouter provider is generated through Pi itself', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openrouter', openrouterModel: 'black-forest-labs/flux.2-pro' });
    const registry = readyRegistry({
      statuses: { openrouter: { configured: true, source: 'models_json_key' } },
      models: OPENROUTER_MODELS,
      generated: [{ type: 'image', data: pngBytes().toString('base64'), mimeType: 'image/png' }],
    });
    let sent = 0;
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async () => {
        sent += 1;
        return jsonAnswer(200, { data: [] });
      },
    });
    const result = await run(tool, { prompt: 'a grey fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(sent, 0, 'openrouter goes through Pi, never through our own wire');
    assert.equal(registry.calls.generateImages.length, 1);
    assert.deepEqual(registry.calls.generateImages[0].model, { provider: 'openrouter', id: 'black-forest-labs/flux.2-pro' });
    assert.deepEqual(registry.calls.generateImages[0].request.input, [{ type: 'text', text: 'a grey fox' }]);
    assert.deepEqual(fs.readFileSync(result.details.path), pngBytes());
  });

  test('a model picked in /image-generation is the model that provider\'s calls send', async () => {
    const agentRoot = scratchRoot();
    const env = { PI_CODING_AGENT_DIR: agentRoot };
    // The real command, over Pi's own document, with its picker scripted: the round trip starts
    // at the choice a person makes and ends at the wire.
    const answers = [
      'External providers',
      (options) => options.find((line) => line.startsWith('OpenAI · ')),
      'gpt-image-1-mini',
      'default',
    ];
    const ui = {
      notify() {},
      setStatus() {},
      async select(_title, options) {
        const next = answers.shift();
        return typeof next === 'function' ? next([...options]) : next;
      },
    };
    await require('../../lib/image-generation/command.ts').runImageModelCommand({
      ctx: { cwd: process.cwd() },
      env,
      modelsRoot: path.join(agentRoot, 'image-models'),
      catalog: [],
      binding: null,
      ui,
      registry: readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } }),
    });
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8')).imageGeneration,
      { openaiModel: 'gpt-image-1-mini' },
      'the picker writes the pick under that provider\'s own key, and selects no provider',
    );

    const sent = [];
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async (url, init) => {
        sent.push({ url, init });
        return jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] });
      },
    });
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['background', 'outputFormat', 'prompt', 'referencedImagePaths', 'saveDir', 'seed', 'size'], 'the tool offers no model value at all');
    const ctx = { ...sessionCtx(), modelRegistry: readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } }) };
    const result = await run(tool, { prompt: 'a red fox' }, { ctx });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(JSON.parse(sent[0].init.body).model, 'gpt-image-1-mini', 'and sends the model stored for that provider over the openai wire');
    assert.equal(result.details.model, 'openai:gpt-image-1-mini');
    assert.equal(storedBlock(agentRoot).provider, 'openai', 'the resolved provider is persisted beside it');
  });

  test('a provider refusal after the send is its own sentence, and the placeholder is cleaned up', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai' });
    const registry = readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } });
    const cases = [
      [jsonAnswer(401, { error: 'RAW-BODY-THAT-MUST-NEVER-BE-PRINTED' }),
        'image generation was rejected by the openai image provider; check that provider\'s credential in Pi. Nothing was saved and nothing is retried.'],
      // S20 (d): an exhausted quota or rate limit is its own class, told apart by status alone.
      [jsonAnswer(429, { error: 'RAW-BODY-THAT-MUST-NEVER-BE-PRINTED' }),
        'image generation hit an exhausted quota or a rate limit at the image provider. Nothing was saved and nothing is retried.'],
      // S20 (e): a model the provider does not know.
      [jsonAnswer(404, { error: 'RAW-BODY-THAT-MUST-NEVER-BE-PRINTED' }),
        'The image provider does not know the model stored for it: choose another model with /image-generation. Nothing was saved and nothing is retried.'],
      [jsonAnswer(500, { error: 'RAW-BODY-THAT-MUST-NEVER-BE-PRINTED' }),
        'image generation was refused by the backend. Nothing was saved and nothing is retried.'],
      [jsonAnswer(200, { data: [] }),
        'image generation could not confirm an image. Nothing was saved and nothing is retried.'],
    ];
    for (const [answer, expected] of cases) {
      const { tool } = makeTool({ agentRoot, fetchImpl: async () => answer });
      const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
      assert.equal(result.isError, true);
      assertSameText(textOf(result), expected);
      assert.equal(textOf(result).includes('RAW-BODY'), false, 'no backend body reaches the answer');
      assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the reserved placeholder is removed');
    }
  });

  test('bytes a provider sends that are not a PNG are refused, never relabelled', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai' });
    const registry = readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } });
    const jpeg = Buffer.from('\xff\xd8\xff\xe0 not a png at all');
    const { tool } = makeTool({ agentRoot, fetchImpl: async () => jsonAnswer(200, { data: [{ b64_json: jpeg.toString('base64') }] }) });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError, true);
    assertTextMatches(textOf(result), /^image generation could not confirm an image: the bytes are not a PNG this tool accepts/);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), []);
  });

  test('the destination rules are the same on the provider route', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai' });
    const registry = readyRegistry({ statuses: { openai: { configured: true, source: 'environment' } } });
    const project = scratchRoot();
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async () => jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] }),
    });
    const result = await run(
      tool,
      { prompt: 'a red fox', saveDir: path.join(project, 'assets') },
      { ctx: { ...sessionCtx(), modelRegistry: registry } },
    );
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(path.dirname(result.details.path), path.join(project, 'assets'), 'saveDir still wins');
    assert.ok(textOf(result).includes(CALL_DIR_SAVED_LINE));
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'the default tree is not created when a directory is named');
  });

  test('a stored provider that is not ready falls back to the ready subscription login', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai', openaiModel: 'gpt-image-1' });
    const { tool, seen } = makeTool({ agentRoot });
    // openai holds no key and codex does: the selection moves, and the subscription route runs.
    const registry = statusRegistry({ 'openai-codex': { configured: true, source: 'stored' } });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(result.details.model, 'codex:gpt-6-astra', 'the subscription transport and its routing default');
    assert.equal(seen.auth, 1, 'the subscription login is what the resolved provider resolves');
    assert.equal(seen.request, 1, 'and it goes through the subscription transport');
  });

  test('the subscription route resolves no roster credential and reaches no image wire', async () => {
    const { tool } = makeTool({
      fetchImpl: async () => {
        throw new Error('the subscription route must not reach the image wires');
      },
    });
    // Only the LOCAL status is read (S15 needs it to resolve), and no credential at all.
    const reads = [];
    const registry = {
      getProviderAuthStatus(provider) {
        reads.push(provider);
        return provider === 'openai-codex' ? { configured: true, source: 'stored' } : {};
      },
      isUsingOAuth: (model) => OAUTH_ONLY_IDS.includes(model.provider),
      getProviderAuth() {
        throw new Error('the subscription route resolves its own login');
      },
      generateImages() {
        throw new Error('the subscription route generates nothing through Pi');
      },
    };
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(result.details.model, 'codex:gpt-6-astra');
    assert.equal(reads.includes('openai-codex'), true, 'the subscription readiness is what the resolution reads');
  });
});

describe('a request is validated before any directory or quota is spent', () => {
  test('a missing or blank prompt is refused with nothing else called', async () => {
    const { tool, seen, agentRoot } = makeTool();
    const message = "image_generate needs a prompt: pass the user's request in `prompt`.";
    for (const prompt of [undefined, null, '', '   ', '\n\t ', 42, {}]) {
      const result = await run(tool, { prompt });
      assert.equal(result.isError, true, `prompt ${JSON.stringify(prompt)} is refused`);
      assertSameText(textOf(result), message);
    }
    assert.equal(seen.auth, 0, 'no login is resolved');
    assert.equal(seen.request, 0, 'nothing is dispatched');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'no generated-images directory is opened');
  });

  test('the prompt is bounded at 32,000 characters, counted inclusively', async () => {
    const { tool, seen, agentRoot } = makeTool();
    const tooLong = 'x'.repeat(32001);
    const refused = await run(tool, { prompt: tooLong });
    assert.equal(refused.isError, true);
    assert.equal(textOf(refused), 'image_generate takes at most 32000 characters in `prompt`; this one has 32001.');
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
  });

  test('exactly 32,000 characters is accepted, and the prompt travels verbatim', async () => {
    const { tool, seen } = makeTool();
    const prompt = 'y'.repeat(32000);
    const result = await run(tool, { prompt });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(seen.payloads[0].prompt === prompt, true, 'the prompt is not trimmed, rewritten or shortened');
  });

  test('an unknown or non-string model is refused as a parameter this tool does not have, and never echoes it', async () => {
    // T26 (S16): the provider cannot be chosen per call, so any `model` value is refused with the one
    // sentence naming where it IS chosen. Nothing is resolved, opened or sent.
    const refused = 'image_generate has no `model` option: the image provider is the one selected in /image-generation, and its stored model is what a call sends. Nothing was sent.';
    const cases = [
      ['dall-e', 'dall-e'],
      [null, 'null'],
      [42, '42'],
      [['chatgpt-subscription'], 'chatgpt-subscription'],
    ];
    for (const [model, echoed] of cases) {
      const { tool, seen, agentRoot } = makeTool();
      const result = await run(tool, { prompt: 'a red fox', model });
      assert.equal(result.isError, true, JSON.stringify(model));
      assertSameText(textOf(result), refused);
      assert.equal(textOf(result).includes(echoed), false, 'the refused value is not echoed');
      assert.equal(seen.auth, 0);
      assert.equal(seen.request, 0);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });

  test('the model that runs is the one selected in /image-generation, for the resolved provider', async () => {
    const agentRoot = scratchRoot();
    const { tool } = makeTool({ agentRoot });
    for (const params of [{ prompt: 'a red fox' }, { prompt: 'a red fox', saveDir: undefined }]) {
      const result = await run(tool, params);
      assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
      assert.equal(result.details.model, 'codex:gpt-6-astra', 'the subscription routing default, named provider-qualified');
    }
  });

  test('an unsupported parameter is refused, never silently ignored', async () => {
    const refused = 'image_generate takes only `prompt`, `saveDir`, `background`, `outputFormat` and `referencedImagePaths`, and `seed` and `size` for a local model; it has no quality, count, aspect-ratio or provider control.';
    const cases = [
      [{ prompt: 'a red fox', n: 2 }, '2'],
      [{ prompt: 'a red fox', steps: 12 }, '12'],
      [{ prompt: 'a red fox', quality: 'high' }, 'high'],
      [{ prompt: 'a red fox', aspectRatio: '16:9' }, '16:9'],
      [{ prompt: 'a red fox', arbitraryKey: 'anything' }, 'anything'],
    ];
    for (const [params, echoed] of cases) {
      const { tool, seen, agentRoot } = makeTool();
      const result = await run(tool, params);
      assert.equal(result.isError, true, Object.keys(params).join(','));
      assertSameText(textOf(result), refused);
      assert.equal(textOf(result).includes(echoed), false, `${Object.keys(params).join(',')}: the rejected value is never echoed`);
      assert.equal(seen.auth, 0, 'no login is resolved');
      assert.equal(seen.request, 0, 'nothing is dispatched');
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'no directory is opened');
    }
  });

  test('a generation option the chosen route cannot take is ignored and reported, and the image is still made', async () => {
    // `size` and `seed` are the local route's, and a route whose backend produces the image takes
    // neither. Passing one there no longer stops work that was already asked for: the call runs, and
    // the answer names what it ignored, so nobody believes a seed was applied when it was not.
    const cases: any[] = [
      [{ prompt: 'a red fox', size: '1536x1024' }, 'size'],
      [{ prompt: 'a red fox', seed: 7 }, 'seed'],
    ];
    for (const [params, name] of cases) {
      const { tool, seen, agentRoot } = makeTool();
      const result = await run(tool, params);
      assert.notEqual(result.isError, true, `${name}: the call is not refused`);
      assert.match(textOf(result), new RegExp(`ignored: ${name} — .*produces the image and takes no such value`),
        `${name}: the answer names what it ignored and why`);
      assert.ok(result.details.ignored.includes(name), `${name}: details carries the ignored field`);
      assert.equal(result.details.seed, undefined, `${name}: no seed is reported as applied`);
      if (params.size !== undefined) {
        assert.equal(textOf(result).includes(params.size), false,
          'the ignored size is never echoed as if it had been applied');
      }
      assert.equal(seen.request, 1, `${name}: the image is still requested`);
      assert.equal(createdIn(generatedRoot(agentRoot)).length, 1, `${name}: and it is saved`);
    }
  });
});

describe('the login is resolved on invocation and never guessed', () => {
  const loginHint = '/login codex-images';
  const accountHint = '/login openai-codex';

  test('no resolved login is a login failure, before any directory or dispatch', async () => {
    for (const resolveAuth of [async () => null, async () => ({}), async () => ({ accessToken: '' })]) {
      const { tool, seen, agentRoot } = makeTool({ resolveAuth });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assertSameText(textOf(result), 'image generation needs the ChatGPT subscription login. Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.');
      assert.ok(textOf(result).includes(loginHint), 'the preferred remedy is named');
      assert.ok(textOf(result).includes(accountHint), 'and the account login Pi already holds');
      assert.equal(seen.request, 0, 'nothing was dispatched, so no quota was used');
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });

  test('the login adapter says which login failure it is, and every one of them names the command', async () => {
    const authError = (code, message) => Object.assign(new Error(message), { name: 'ImageAuthError', code });
    const cases = [
      [authError('login_required', 'Image login required. Run /login codex-images, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex).'),
        'image generation needs the ChatGPT subscription login. Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.'],
      [authError('relogin_required', 'The image login could not be resolved. Run /login codex-images again, or renew the account login (/login openai-codex).'),
        'image generation needs its image login renewed. Run /login codex-images again and retry; no other billing is used.'],
      [authError('account_missing', 'This login does not identify a ChatGPT subscription account. Run /login codex-images, or renew the account login (/login openai-codex).'),
        'image generation cannot use the stored token: it carries no subscription account. Run /login codex-images again and retry; no other billing is used. Nothing was sent.'],
      // A renewal for another account is a renewal this login has to start again: it maps to the same
      // renewal sentence, which offers only the image login.
      [authError('account_mismatch', 'The renewed login belongs to a different ChatGPT account. Run /login codex-images again.'),
        'image generation needs its image login renewed. Run /login codex-images again and retry; no other billing is used.'],
      [new Error('no codex credentials'),
        'image generation could not resolve the ChatGPT subscription login. Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.'],
    ];
    for (const [error, expected] of cases) {
      const { tool, seen, agentRoot } = makeTool({ resolveAuth: async () => { throw error; } });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assertSameText(textOf(result), expected);
      assert.ok(textOf(result).includes(loginHint));
      assert.equal(textOf(result).includes('no codex credentials'), false, 'the adapter\'s own text is never printed');
      assert.equal(seen.request, 0);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });

  test('a token without the provider account id is refused before dispatch, as a re-login', async () => {
    // T1 owns the primary rejection of a token without the routing claim; this is the
    // injected-contract boundary the tool keeps because T2 refuses a blank account id.
    // The request never reaches the wire, and it is NOT a missing login: the token exists.
    for (const accountId of [undefined, null, '', '   ']) {
      const { tool, seen, agentRoot } = makeTool({ resolveAuth: async () => ({ accessToken: 'token-value', accountId }) });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assertSameText(
        textOf(result),
        'image generation cannot use the stored token: it carries no subscription account. Run /login codex-images again and retry; no other billing is used. Nothing was sent.',
      );
      assert.equal(/needs the ChatGPT subscription login/.test(textOf(result)), false, 'never labelled a missing login');
      assert.equal(seen.request, 0, 'no request and no borrowed account: nothing was sent');
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'and no directory was opened');
    }
  });

  test('a rejected login or backend is its own failure, never the indeterminate one', async () => {
    const { tool, seen, agentRoot } = makeTool({
      requestImage: async () => {
        seen.request += 1;
        const error: any = new Error('the subscription refused this token');
        error.kind = 'rejected';
        throw error;
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation was rejected. Run /login codex-images again and retry; no other billing is used.');
    assert.ok(textOf(result).includes(loginHint), 'the preferred remedy is named');
    // A rejected login is renewed on the image login only: the account login is never offered in a
    // state this tool did not read it in.
    assert.equal(textOf(result).includes(accountHint), false, 'and the account login is not offered here');
    assert.equal(textOf(result).includes('the subscription refused this token'), false, 'no transport text reaches the result');
    assert.equal(seen.request, 1, 'one request, no retry');
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the reserved placeholder is gone, and the session scope stays');
  });

  test('an error nobody classified is indeterminate, and still nothing is retried', async () => {
    const { tool, seen, agentRoot } = makeTool({
      requestImage: async () => {
        seen.request += 1;
        throw new Error('the stream ended early');
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assertSameText(textOf(result), 'image generation could not confirm an image. Nothing was saved and nothing is retried.');
    assert.equal(textOf(result).includes('the stream ended early'), false, 'no transport text reaches the result');
    assert.equal(seen.request, 1);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), []);
  });

  test('the transport codes land in the failures the design requires', async () => {
    const transportError = (code, message) => Object.assign(new Error(message), { name: 'SubscriptionImageError', code });
    const cases = [
      ['auth_rejected', /^image generation was rejected\. Run \/login codex-images again and retry; no other billing is used\.$/],
      ['backend_rejected', /^image generation was refused by the backend\. Nothing was saved and nothing is retried\.$/],
      ['generation_failed', /^image generation was refused by the backend\./],
      // S20 (d) and (e), told apart by the status-derived code alone.
      ['rate_limited', /^image generation hit an exhausted quota or a rate limit at the image provider\. Nothing was saved and nothing is retried\.$/],
      ['model_unknown', /^The image provider does not know the model stored for it: choose another model with \/image-generation\. Nothing was saved and nothing is retried\.$/],
      ['malformed_response', /^image generation could not confirm an image\. Nothing was saved and nothing is retried\.$/],
      ['incomplete_response', /^image generation could not confirm an image\./],
      ['too_large', /^image generation could not confirm an image\./],
      ['redirect_refused', /^image generation could not confirm an image\./],
      ['cancelled', /^image_generate was cancelled before it finished/],
    ];
    for (const [code, expected] of cases) {
      const { tool, seen, agentRoot } = makeTool({
        requestImage: async () => {
          seen.request += 1;
          throw transportError(code, `RAW-${code}-BODY`);
        },
      });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true, code);
      assertTextMatches(textOf(result), expected, code);
      assert.equal(textOf(result).includes(`RAW-${code}-BODY`), false, `${code}: no transport text reaches the result`);
      assert.equal(seen.request, 1, `${code}: one request, never a retry`);
      assert.deepEqual(createdIn(sessionDir(agentRoot)), [], `${code}: the reserved placeholder is gone`);
    }
  });
});

describe('the original is saved once, privately, and returned twice', () => {
  test('one exact basename in the session folder, the true MIME and the bytes on disk', async () => {
    const bytes = pngBytes(320, 200);
    const { tool, seen, agentRoot } = makeTool({ requestImage: async (request) => { seen.request += 1; seen.payloads.push(request); seen.stages.push(typeof request.onStage); return { bytes }; } });
    const result = await run(tool, { prompt: 'a red fox in snow' });

    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(result.content.length, 2, 'one text part and the image itself');
    assert.equal(result.content[0].type, 'text');
    assert.equal(result.content[1].type, 'image');
    assert.equal(result.content[1].mimeType, 'image/png', 'the MIME follows the signature the bytes carry');
    assert.equal(result.content[1].data === bytes.toString('base64'), true, 'the inline image is exactly what was saved');

    const file = result.details.path;
    assert.ok(path.isAbsolute(file), 'the path is absolute');
    assert.equal(path.dirname(file), sessionDir(agentRoot), "it lives in Pi's generated-images directory, in this session's own folder");
    assert.match(path.basename(file), /^image-\d{8}T\d{6}-[0-9a-f]{8}\.png$/, 'the basename is the generated name, nothing else');
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700, 'the session folder is private');
    assert.deepEqual(fs.readFileSync(file), bytes, 'the file holds exactly the bytes the backend returned');
    assert.equal(fs.statSync(file).size, bytes.length, 'the reserved placeholder was truncated to the real image');
    assert.equal(result.details.mimeType, 'image/png');
    assert.equal(result.details.bytes, bytes.length);
    assert.ok(textOf(result).includes(file), 'the text names the saved path');
    assert.ok(textOf(result).includes(DEFAULT_SAVED_LINE), `the text says where it really lives:`);

    const payload = seen.payloads[0];
    assert.equal(payload.accessToken, 'token-value');
    assert.equal(payload.accountId, 'acct_1');
    assert.equal(seen.stages[0], 'function', 'the stage seam is handed to the transport');
    assert.equal(seen.request, 1);
    // The tool's 8 MiB display/storage cap is forwarded, so T2's 32 MiB default never
    // downloads bytes this tool would refuse.
    assert.deepEqual(payload.limits, { maxImageBytes: 8 * 1024 * 1024, maxResponseBytes: payload.limits.maxResponseBytes });
    assert.ok(payload.limits.maxResponseBytes > payload.limits.maxImageBytes, 'room for the base64 and the frames around it');
    assert.ok(payload.limits.maxResponseBytes < 32 * 1024 * 1024 + 16 * 1024 * 1024, 'and still under the transport defaults');
  });

  test('a second request takes a new name in the same folder and never overwrites the first', async () => {
    let call = 0;
    const { tool, agentRoot } = makeTool({
      requestImage: async () => {
        call += 1;
        return { bytes: pngBytes(call, call) };
      },
    });
    const first = await run(tool, { prompt: 'a red fox' });
    const second = await run(tool, { prompt: 'a blue fox' });
    assert.notEqual(first.details.path, second.details.path);
    assert.equal(path.dirname(first.details.path), sessionDir(agentRoot), 'the two originals share the session folder');
    assert.equal(path.dirname(second.details.path), sessionDir(agentRoot));
    assert.deepEqual(fs.readFileSync(first.details.path), pngBytes(1, 1), 'the first original still holds its own bytes');
    assert.deepEqual(fs.readFileSync(second.details.path), pngBytes(2, 2));
    assert.deepEqual(createdIn(sessionDir(agentRoot)).sort(), [path.basename(first.details.path), path.basename(second.details.path)].sort());
  });
});

// T7 (S7): the DEFAULT destination is Pi's own generated-images directory under the agent
// dir, scoped by session, and one per-call directory can be asked for instead. Every case
// below reads the public boundary — the absolute path the answer names and what is on disk —
// and every fixture's agent dir is a scratch directory, never the real home.
describe("the default destination is Pi's generated-images directory, scoped by session", () => {
  test('the default path is <agent dir>/generated-images/<session id>/', async () => {
    const { tool, agentRoot } = makeTool();
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: sessionCtx('session-abc') });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(path.dirname(result.details.path), sessionDir(agentRoot, 'session-abc'));
    assert.ok(fs.existsSync(result.details.path), 'the original is really there');
    assert.ok(textOf(result).includes(DEFAULT_SAVED_LINE), `the answer names the real destination:`);
  });

  test('PI_CODING_AGENT_DIR moves the whole tree, and ~/.pi/agent is the fallback', async () => {
    const home = scratchRoot();
    const agentRoot = scratchRoot();
    const viaHome = makeTool({ env: { HOME: home } });
    const first = await run(viaHome.tool, { prompt: 'a red fox' });
    assert.notEqual(first.isError, true, textOf(first));
    assert.equal(path.dirname(first.details.path), path.join(home, '.pi', 'agent', 'generated-images', SESSION_ID));

    const viaEnv = makeTool({ env: { PI_CODING_AGENT_DIR: agentRoot, HOME: home } });
    const second = await run(viaEnv.tool, { prompt: 'a red fox' });
    assert.notEqual(second.isError, true, textOf(second));
    assert.equal(path.dirname(second.details.path), sessionDir(agentRoot), 'the override wins over the home default');
    assert.equal(path.dirname(first.details.path), path.join(home, '.pi', 'agent', 'generated-images', SESSION_ID), 'and the two destinations are different trees');
  });

  test('a session id that would name another directory is reduced to one safe segment', async () => {
    const { tool, agentRoot } = makeTool();
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: sessionCtx('../../etc') });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    const scope = path.relative(generatedRoot(agentRoot), path.dirname(result.details.path));
    assert.equal(scope.includes(path.sep), false, 'the scope is one segment, never a path');
    assert.match(scope, /^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'and carries nothing that could climb out');
    assert.ok(fs.existsSync(result.details.path));
  });

  test('no session id falls back to one shared scope, and the answer says so', async () => {
    const { tool, agentRoot } = makeTool();
    const contexts = [
      ['no session manager', { cwd: process.cwd(), modelRegistry: codexRegistry() }],
      ['an empty id', { cwd: process.cwd(), modelRegistry: codexRegistry(), sessionManager: { getSessionId: () => '' } }],
      ['a throwing id', { cwd: process.cwd(), modelRegistry: codexRegistry(), sessionManager: { getSessionId: () => { throw new Error('no session'); } } }],
      ['an id that is only dots', { cwd: process.cwd(), modelRegistry: codexRegistry(), sessionManager: { getSessionId: () => '..' } }],
    ];
    for (const [name, ctx] of contexts) {
      const result = await run(tool, { prompt: 'a red fox' }, { ctx });
      assert.equal(result.isError === true, false, `${name}: the tool answers instead of refusing`);
      assert.equal(path.dirname(result.details.path), path.join(generatedRoot(agentRoot), 'no-session'), name);
      assert.ok(textOf(result).includes(SHARED_SCOPE_SAVED_LINE), `${name}: the answer names the fallback:`);
    }
  });

  // S5 (image-ux-fixes): this tool is one of the components that saves into `art/staging`, so a call
  // that saves there ensures the repository ignores it — only for that exact directory, in any of the
  // convention's three spellings, byte-safely, and never at the cost of the save itself.
  test('S5: a save into the repository\'s own art/staging ensures .gitignore ignores it', async () => {
    const repo = scratchRoot();
    fs.mkdirSync(path.join(repo, '.git'));
    const { tool } = makeTool();
    const result = await run(tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, 'the save is not failed by it');
    assert.equal(path.dirname(result.details.path), path.join(repo, 'art', 'staging'));
    assert.ok(fs.existsSync(result.details.path), 'the image is saved');
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'art/staging/\n', 'the entry the convention spells is appended');
    assert.ok(textOf(result).includes(CALL_DIR_SAVED_LINE), 'and no notice was added to the answer');

    // The three spellings the convention accepts are all protection, so no byte is added to them.
    for (const existing of ['art/staging/', 'art/staging', 'art/staging/**']) {
      const protectedRepo = scratchRoot();
      fs.mkdirSync(path.join(protectedRepo, '.git'));
      const content = `node_modules/\n${existing}\n`;
      fs.writeFileSync(path.join(protectedRepo, '.gitignore'), content);
      const protectedTool = makeTool();
      const kept = await run(protectedTool.tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, protectedRepo) });
      assert.equal(kept.isError === true, false, existing);
      assert.equal(fs.readFileSync(path.join(protectedRepo, '.gitignore'), 'utf8'), content, `${existing}: the bytes are unchanged`);
    }

    // A file that does not end with a newline gets one before the entry, and every existing byte stays.
    const noNewline = scratchRoot();
    fs.mkdirSync(path.join(noNewline, '.git'));
    fs.writeFileSync(path.join(noNewline, '.gitignore'), 'node_modules/');
    const appended = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, noNewline) });
    assert.equal(appended.isError === true, false);
    assert.equal(fs.readFileSync(path.join(noNewline, '.gitignore'), 'utf8'), 'node_modules/\nart/staging/\n',
      'the entry follows a newline and every existing byte survives');

    // Another directory, or no repository at all, leaves the file alone. A directory INSIDE the drafts
    // directory is the same drafts directory: the entry the convention spells covers it too.
    const otherRepo = scratchRoot();
    fs.mkdirSync(path.join(otherRepo, '.git'));
    for (const saveDir of ['assets', 'art/other-drafts']) {
      const other = await run(makeTool().tool, { prompt: 'a red fox', saveDir }, { ctx: sessionCtx(SESSION_ID, otherRepo) });
      assert.equal(other.isError === true, false, saveDir);
    }
    assert.equal(fs.existsSync(path.join(otherRepo, '.gitignore')), false, 'nothing is written for another directory');
    const nested = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging/drafts' }, { ctx: sessionCtx(SESSION_ID, otherRepo) });
    assert.equal(nested.isError === true, false, 'the save in a directory inside it is not failed by it');
    assert.equal(path.dirname(nested.details.path), path.join(otherRepo, 'art', 'staging', 'drafts'));
    assert.equal(fs.readFileSync(path.join(otherRepo, '.gitignore'), 'utf8'), 'art/staging/\n',
      'a directory inside the drafts directory is covered by the same entry');

    const loose = scratchRoot();
    const outside = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, loose) });
    assert.equal(outside.isError === true, false);
    assert.equal(fs.existsSync(path.join(loose, '.gitignore')), false, 'no repository, no entry');

    // A `.gitignore` that cannot be read is silence: the image is saved and answered as always.
    const unreadable = scratchRoot();
    fs.mkdirSync(path.join(unreadable, '.git'));
    fs.mkdirSync(path.join(unreadable, '.gitignore'));
    const silence = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, unreadable) });
    assert.equal(silence.isError === true, false, 'the save is not failed by an unreadable file');
    assert.ok(fs.existsSync(silence.details.path), 'the image is saved');
    assert.ok(textOf(silence).includes(CALL_DIR_SAVED_LINE), 'and the answer says exactly where it lives');
  });

  // S5: a rule naming one file inside the directory is a different rule, so it protects the directory
  // nothing and the convention's own entry is appended.
  test('S5: a single-file rule is not protection of the directory', async () => {
    const repo = scratchRoot();
    fs.mkdirSync(path.join(repo, '.git'));
    fs.writeFileSync(path.join(repo, '.gitignore'), 'art/staging/draft.png\n');
    const { tool } = makeTool();
    const result = await run(tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, 'the save is not failed by it');
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'art/staging/draft.png\nart/staging/\n',
      'one file ignored is not the directory ignored');
  });

  // S5: git reads a `.gitignore` top to bottom and the last matching rule wins, so an entry a later
  // `!` negation cancels protects nothing — and appending is what wins, because it comes last.
  test('S5: a later negation means the directory is unprotected, so the entry is appended', async () => {
    const repo = scratchRoot();
    fs.mkdirSync(path.join(repo, '.git'));
    const content = 'art/staging/\n!art/staging/\n';
    fs.writeFileSync(path.join(repo, '.gitignore'), content);
    const { tool } = makeTool();
    const result = await run(tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, 'the save is not failed by it');
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), content + 'art/staging/\n',
      'the rule that wins last is the one appended');
  });

  // S5: the shapes of the rule below, and the four spellings that are protection, ask git itself
  // (`git check-ignore`) whether the draft this call saved is really ignored, in a repository git
  // made: a rule the tool reads one way and git reads another is exactly what left drafts versioned,
  // and no file-content assertion can stand in for git's answer.
  test('S5: a rule indented by a leading space protects nothing, and the saved draft is ignored', { skip: GIT_SKIP }, async () => {
    // git keeps a leading space as part of the pattern — ` art/staging/` names another path — and a
    // no-break byte is not whitespace to git at all, so neither rule protects the directory.
    for (const [name, content] of [
      ['a space', Buffer.from(' art/staging/\n', 'latin1')],
      ['a no-break byte', Buffer.concat([Buffer.from([0xa0]), Buffer.from('art/staging/\n', 'latin1')])],
    ]) {
      const repo = gitRepository();
      fs.writeFileSync(path.join(repo, '.gitignore'), content);
      const result = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
      assert.equal(result.isError === true, false, `${name}: the save is not failed by it`);
      assert.equal(gitIgnores(repo, result.details.path), true, `${name}: git ignores the draft this call saved`);
    }
  });

  // S5: `!/art/staging/` is the entry `art/staging/` anchored at the repository root, and a negation
  // cancels it. A rule the tool does not recognise as a negation reads as protection and leaves the
  // draft versioned.
  test('S5: an anchored negation cancels the entry, and the saved draft is ignored', { skip: GIT_SKIP }, async () => {
    const repo = gitRepository();
    fs.writeFileSync(path.join(repo, '.gitignore'), 'art/staging/\n!/art/staging/\n');
    const result = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, 'the save is not failed by it');
    assert.equal(gitIgnores(repo, result.details.path), true, 'git ignores the draft this call saved');
  });

  // S5: a glob that names one extension says nothing about a draft of another, so it is not
  // protection of the directory. The saved draft here is a webp the rule does not name — only the
  // convention's own entry keeps it out of version control.
  test('S5: a glob that names one extension protects nothing, and the saved draft is ignored', { skip: GIT_SKIP }, async () => {
    const repo = gitRepository();
    fs.writeFileSync(path.join(repo, '.gitignore'), 'art/staging/*.png\n');
    const tool = makeTool({ requestImage: async () => ({ bytes: webpImage() }) }).tool;
    const result = await run(tool, { prompt: 'a red fox', saveDir: 'art/staging', outputFormat: 'webp' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, textOf(result));
    assert.match(result.details.path, /\.webp$/, 'the saved draft carries the extension that rule does not name');
    assert.equal(gitIgnores(repo, result.details.path), true, 'git ignores the draft this call saved');
  });

  // S5: the last matching line decides, and a negation means not protected — appending is what wins,
  // because it comes last.
  test('S5: a later negation is the rule that decides, and the saved draft is ignored', { skip: GIT_SKIP }, async () => {
    const repo = gitRepository();
    fs.writeFileSync(path.join(repo, '.gitignore'), 'art/staging/\n!art/staging/\n');
    const result = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, 'the save is not failed by it');
    assert.equal(gitIgnores(repo, result.details.path), true, 'git ignores the draft this call saved');
  });

  // S5: the directory's protection is its own rule, and git is asked with four probes, so a negation
  // of the directory itself — spelled with a wildcard the same way (`!art/stag*/`) — cancels it, and
  // a save in a directory INSIDE it is covered by the same `art/staging/` entry. Either one left
  // unhandled leaves the draft git will version.
  test('S5: wildcard negation and nested saves cannot expose drafts', { skip: GIT_SKIP }, async () => {
    for (const [name, content, saveDir] of [
      ['a wildcard negation of the directory', 'art/staging/\n!art/stag*/\n', 'art/staging'],
      ['a save in a directory inside it', 'notes.txt\n', 'art/staging/sub'],
    ]) {
      const repo = gitRepository();
      fs.writeFileSync(path.join(repo, '.gitignore'), content);
      const result = await run(makeTool().tool, { prompt: 'a red fox', saveDir }, { ctx: sessionCtx(SESSION_ID, repo) });
      assert.equal(result.isError === true, false, `${name}: the save is not failed by it`);
      assert.equal(gitIgnores(repo, result.details.path), true, `${name}: git ignores the draft this call saved`);
      const written = fs.readFileSync(path.join(repo, '.gitignore'), 'utf8');
      assert.ok(written.endsWith('art/staging/\n'), `${name}: the entry is appended last, got ${JSON.stringify(written)}`);
    }
  });

  // S5: a negation naming one draft inside the directory is a person's own exception, so the directory
  // entry is never appended over it — `art/staging/**` keeps every other draft out of version control,
  // and the file the person excepted stays versionable.
  test('S5: a directory negation does not cancel a recursive contents rule', { skip: GIT_SKIP }, async () => {
    const repo = gitRepository();
    const content = 'art/staging/**\n!art/staging/\n!art/staging/hero.png\n';
    fs.writeFileSync(path.join(repo, '.gitignore'), content);
    const result = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
    assert.equal(result.isError === true, false, 'the save is not failed by it');
    assert.equal(gitIgnores(repo, result.details.path), true, 'git ignores the draft this call saved');
    const hero = path.join(repo, 'art', 'staging', 'hero.png');
    fs.writeFileSync(hero, pngBytes());
    assert.equal(gitIgnores(repo, hero), false, 'the exception the person wrote still holds');
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), content, 'no byte is added to a file holding an exception');
  });

  // S5: a glob that names the directory protects it as written, and a CRLF terminator is still a rule
  // about the directory — in both cases nothing is appended and both levels of draft stay ignored.
  test('S5: wildcard and CRLF directory rules preserve bytes and protect both levels', { skip: GIT_SKIP }, async () => {
    for (const content of ['art/stag*/\n', 'art/staging/\r\n']) {
      const repo = gitRepository();
      fs.writeFileSync(path.join(repo, '.gitignore'), content);
      const result = await run(makeTool().tool, { prompt: 'a fern', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
      assert.ok(fs.existsSync(result.details.path), `${JSON.stringify(content)}: the save landed`);
      assert.ok(gitIgnores(repo, result.details.path), `${JSON.stringify(content)}: git ignores the saved draft`);
      assert.deepEqual(fs.readFileSync(path.join(repo, '.gitignore')), Buffer.from(content), `${JSON.stringify(content)}: no byte is added`);
      for (const leaf of ['probe.png', 'probe.psd', 'sub/probe.png', 'sub/probe.psd']) {
        const draft = path.join(repo, 'art', 'staging', leaf);
        fs.mkdirSync(path.dirname(draft), { recursive: true });
        fs.writeFileSync(draft, 'draft');
        assert.ok(gitIgnores(repo, draft), `${JSON.stringify(content)}: ${leaf} is ignored too`);
      }
    }
  });

  // S5: every spelling that names every draft in the directory is protection, so no byte is appended
  // to it — `art/staging/*` included, which the loop above (a made-up `.git` directory) does not cover.
  test('S5: the four spellings that name the directory are protection, and the draft is ignored', { skip: GIT_SKIP }, async () => {
    for (const existing of ['art/staging/', 'art/staging', 'art/staging/**', 'art/staging/*']) {
      const repo = gitRepository();
      const content = `node_modules/\n${existing}\n`;
      fs.writeFileSync(path.join(repo, '.gitignore'), content);
      const result = await run(makeTool().tool, { prompt: 'a red fox', saveDir: 'art/staging' }, { ctx: sessionCtx(SESSION_ID, repo) });
      assert.equal(result.isError === true, false, existing);
      assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), content, `${existing}: the bytes are unchanged`);
      assert.equal(gitIgnores(repo, result.details.path), true, `${existing}: git ignores the draft this call saved`);
    }
  });

  test('a per-call saveDir wins over the default and is never ignored', async () => {
    const project = scratchRoot();
    const { tool, agentRoot } = makeTool();
    const directory = path.join(project, 'assets');
    const result = await run(tool, { prompt: 'a red fox', saveDir: directory });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(path.dirname(result.details.path), directory, 'the named directory is where it lands');
    assert.ok(fs.existsSync(result.details.path));
    assert.ok(textOf(result).includes(CALL_DIR_SAVED_LINE), `the answer says the call chose the place:`);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'the default tree is never created when a directory is named');
  });

  test("a relative saveDir resolves against the call's cwd and stays absolute in the answer", async () => {
    const cwd = scratchRoot();
    const { tool } = makeTool();
    const result = await run(tool, { prompt: 'a red fox', saveDir: 'images' }, { ctx: sessionCtx(SESSION_ID, cwd) });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assert.equal(path.dirname(result.details.path), path.join(cwd, 'images'));
    assert.ok(path.isAbsolute(result.details.path));
  });

  test('a saveDir that is not a non-empty string is refused before anything is touched', async () => {
    const refused = "image_generate takes `saveDir` as a non-empty string: omit it to save under Pi's generated-images directory, or name the directory to save in.";
    for (const saveDir of [null, 42, '', '   ', [], {}, true]) {
      const { tool, seen, agentRoot } = makeTool();
      const result = await run(tool, { prompt: 'a red fox', saveDir });
      assert.equal(result.isError, true, JSON.stringify(saveDir));
      assertSameText(textOf(result), refused, JSON.stringify(saveDir));
      assert.equal(seen.auth, 0, 'no login is resolved');
      assert.equal(seen.request, 0, 'nothing is dispatched');
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'no directory is created');
    }
  });

  test('a per-call directory the tool cannot create is refused before any transport call', async () => {
    const agentRoot = scratchRoot();
    const file = path.join(agentRoot, 'a-file-where-a-directory-should-be');
    fs.writeFileSync(file, 'not a directory');
    const { tool, seen } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'a red fox', saveDir: path.join(file, 'assets') });
    assert.equal(result.isError, true);
    assert.equal(seen.request, 0, 'the request is refused before it is dispatched');
    assertTextMatches(textOf(result), /^image generation could not reserve space for the image \([A-Z][A-Z0-9_]+\)\. Nothing was sent, so no quota was used\.$/, textOf(result));
    assert.equal(textOf(result).includes(file), false, 'the raw OS message and the path are never echoed');
  });

  test('a refused request creates neither the default tree nor the directory it named', async () => {
    const project = scratchRoot();
    const { tool, seen, agentRoot } = makeTool();
    const result = await run(tool, { prompt: '   ', saveDir: path.join(project, 'assets') });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), "image_generate needs a prompt: pass the user's request in `prompt`.");
    assert.equal(seen.auth, 0);
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'the default tree is not created for a refused request');
    assert.equal(fs.existsSync(path.join(project, 'assets')), false, 'and the named directory is not created either');
  });

  test('a missing login refuses before the destination is created', async () => {
    const { tool, seen, agentRoot } = makeTool({ resolveAuth: async () => null });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation needs the ChatGPT subscription login. Run /login codex-images and retry, or use the ChatGPT/Codex account login Pi already holds (/login openai-codex); no other billing is used.');
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'the login is refused before any directory is created');
  });

  test('a generated name that is already taken is refused, and the file that was there is untouched', async () => {
    const agentRoot = scratchRoot();
    const existing = Buffer.from('an original this call did not write');
    let takenPath = null;
    const { tool, seen } = makeTool({
      agentRoot,
      io: {
        // Another writer of the same session folder already holds the generated name. The
        // reservation is the one place that decides (the real IO opens with `wx`), so this
        // stands in for that collision: the file must survive the refusal and the cleanup.
        reserve(file) {
          takenPath = file;
          fs.writeFileSync(file, existing, { flag: 'wx', mode: 0o600 });
          const error: any = new Error('EEXIST and this OS text must never be printed');
          error.code = 'EEXIST';
          throw error;
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation could not reserve space for the image (EEXIST). Nothing was sent, so no quota was used.');
    assert.equal(seen.request, 0, 'a taken name never spends quota');
    assert.equal(textOf(result).includes('must never be printed'), false);
    assert.ok(takenPath !== null, 'the reservation was attempted in this session folder');
    assert.deepEqual(fs.readFileSync(takenPath), existing, 'the file that was already there is neither overwritten nor removed');
  });

  test('the description names the real destination and the optional directory', () => {
    const { tool } = makeTool();
    assert.match(tool.description, /generated-images/);
    assert.match(tool.description, /saveDir/);
    assert.equal(/temporary/.test(tool.description), false, 'the old OS-temp claim is gone');
  });
});

describe('the bytes are bounded and only a truthful PNG is accepted', () => {
  const cases: any[] = [
    ['an empty body', () => Buffer.alloc(0), /empty/],
    ['bytes that are not bytes', () => ({}), /something other than image bytes/],
    ['a signature that is not PNG', () => Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)]), /PNG/],
    ['a truncated header', () => pngBytes().subarray(0, 20), /shorter/],
    ['a header that declares no pixels', () => pngBytes(0, 0), /no pixels/],
    ['a header over the side limit', () => pngBytes(20000, 12), /side limit/],
    ['a body over the byte limit', () => Buffer.concat([pngBytes(), Buffer.alloc(8 * 1024 * 1024)]), /over the 8388608-byte cap/],
  ];

  for (const [name, produce, expected] of cases) {
    test(`${name} is refused as indeterminate, with the directory cleaned up and no retry`, async () => {
      let requests = 0;
      const { tool, agentRoot } = makeTool({
        requestImage: async () => {
          requests += 1;
          return { bytes: produce() };
        },
      });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assertTextMatches(textOf(result), /^image generation could not confirm an image: /);
      assertTextMatches(textOf(result), expected);
      assert.equal(requests, 1, 'one request: a rejection is never retried');
      assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the reserved placeholder is removed');
    });
  }
});

describe('storage is reserved before dispatch, so a retry never costs quota', () => {
  const waiting = 'image generation could not reserve space for the image (ENOSPC). Nothing was sent, so no quota was used.';

  test('a refused reservation stops before the request and says no quota was used', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({
      agentRoot,
      io: {
        reserve() {
          const error: any = new Error('an adapter-looking message that is never printed');
          error.code = 'ENOSPC';
          throw error;
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), waiting);
    assert.equal(textOf(result).includes('adapter-looking'), false, 'only the ERRNO code is printed, never the message');
    assert.equal(seen.request, 0, 'the backend was never called, so no quota was spent');
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the placeholder is removed and the session folder stays');
  });

  test('a directory that cannot be created is the same sanitized refusal, never a TypeError', async () => {
    for (const code of ['ENOSPC', 'ENOENT', 'EACCES']) {
      const agentRoot = scratchRoot();
      const expected = `image generation could not reserve space for the image (${code}). Nothing was sent, so no quota was used.`;
      const { tool, seen } = makeTool({
        agentRoot,
        io: {
          ensureDir() {
            const error: any = new Error(`the OS said ${code} and this text must never be printed`);
            error.code = code;
            throw error;
          },
        },
      });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true, code);
      assertSameText(textOf(result), expected, code);
      assert.equal(/TypeError/.test(textOf(result)), false, code);
      assert.equal(textOf(result).includes('the OS said'), false, `${code}: the OS message is never printed`);
      assert.deepEqual(result.details, {}, 'the details carry nothing from the failure');
      assert.equal(seen.request, 0, `${code}: nothing is dispatched`);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], `${code}: no directory is left behind`);
    }
  });

  test('a directory that cannot be created without a usable code still answers the same class', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({
      agentRoot,
      io: {
        ensureDir() {
          throw new Error('the OS said nothing usable');
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation could not reserve space for the image (no space available). Nothing was sent, so no quota was used.');
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
  });

  test('a write that fails after the image arrived is a storage refusal, not a TypeError', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({
      agentRoot,
      io: {
        write() {
          const error: any = new Error('EIO and this text must never be printed');
          error.code = 'EIO';
          throw error;
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation could not keep the image it received (EIO). Nothing is saved and nothing is retried.');
    assertTextMatches(textOf(result), /nothing is saved/i, 'a write that never landed may say so');
    assert.equal(textOf(result).includes('kept'), false, 'and it names no file, because none survived');
    assert.equal(textOf(result).includes('must never be printed'), false);
    assert.equal(seen.request, 1, 'one request, never a retry');
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the placeholder this call reserved is removed');
  });

  test('a written image that survives a failed verification is named, never denied', async () => {
    const agentRoot = scratchRoot();
    const bytes = pngBytes();
    let dispatched = 0;
    const { tool } = makeTool({
      agentRoot,
      io: {
        // The verifier's regression, adapted to this file's seam: the reservation is a
        // no-op, the write really writes, and the verification throws.
        reserve() {},
        write(file, data) {
          fs.writeFileSync(file, data, { mode: 0o600 });
        },
        size() {
          const error: any = new Error('EIO and this OS text must never be printed');
          error.code = 'EIO';
          throw error;
        },
      },
      requestImage: async () => {
        dispatched += 1;
        return { bytes };
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    const answer = textOf(result);
    assert.equal(result.isError, true);
    assert.equal(dispatched, 1, 'exactly one dispatch');
    const saved = answer.match(/(\/[^\s:]+\.png)/);
    assert.ok(saved, `the answer names the file it kept:`);
    assert.equal(fs.existsSync(saved[1]), true, 'and that file is really there');
    assert.deepEqual(fs.readFileSync(saved[1]), bytes, 'byte-identical to what the backend returned');
    assertTextOmits(answer, /nothing (?:is|was) saved/i, 'a kept file is never denied');
    assertTextMatches(answer, /\(EIO\)/, 'the sanitized ERRNO code is still named');
    assert.equal(answer.includes('OS text'), false, 'never the OS message');
    assertTextMatches(answer, /kept/i);
  });

  test('a cleanup that fails never changes the result and never throws', async () => {
    let removals = 0;
    const agentRoot = scratchRoot();
    const failing = makeTool({
      agentRoot,
      io: {
        removeFile() {
          removals += 1;
          throw new Error('EACCES while removing');
        },
      },
      requestImage: async () => ({ bytes: Buffer.from('not a png') }),
    });
    const result = await run(failing.tool, { prompt: 'a red fox' });
    assert.equal(removals, 1, 'cleanup was attempted');
    assert.equal(result.isError, true);
    assertSameText(
      textOf(result),
      'image generation could not confirm an image: the bytes are not a PNG this tool accepts: the body is shorter than a PNG header. Nothing was saved and nothing is retried.',
    );
    assert.equal(textOf(result).includes('EACCES'), false, 'a cleanup failure never changes the classification');

    let keptRemovals = 0;
    const keeping = makeTool({
      agentRoot: scratchRoot(),
      io: {
        removeFile() {
          keptRemovals += 1;
        },
      },
    });
    const saved = await run(keeping.tool, { prompt: 'a red fox' });
    assert.notEqual(saved.isError, true, textOf(saved));
    assert.equal(keptRemovals, 0, 'a successful original is never cleaned up');
  });
});

describe('one deadline covers the whole operation, and an abort is safe', () => {
  test('the deadline includes the login and closes the pending operation', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({
      agentRoot,
      deadlineMs: 30,
      resolveAuth: (_ctx, signal) => new Promise((_resolve, reject) => {
        seen.auth += 1;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    });
    const started = Date.now();
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image_generate timed out after 30 ms, the login included; nothing was saved and nothing is retried.');
    assert.ok(Date.now() - started < 5000, 'the call answers on the deadline instead of waiting for the login');
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
  });

  test('a signal the caller already aborted spends nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const { tool, seen, agentRoot } = makeTool();
    const result = await run(tool, { prompt: 'a red fox' }, { signal: controller.signal });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image_generate was cancelled before it finished; nothing was saved and nothing is retried.');
    assert.equal(seen.auth, 0);
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
  });

  test('an abort while the request is in flight ends the call and removes the placeholder', async () => {
    const controller = new AbortController();
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({
      agentRoot,
      requestImage: (request) => {
        seen.request += 1;
        seen.payloads.push(request);
        request.signal.addEventListener('abort', () => {}, { once: true });
        return new Promise(() => {});
      },
    });
    const pending = run(tool, { prompt: 'a red fox' }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    const result = await pending;
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image_generate was cancelled before it finished; nothing was saved and nothing is retried.');
    assert.equal(seen.request, 1);
    assert.equal(seen.payloads[0].signal.aborted, true, 'the transport is told to stop');
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the reservation does not survive the abort');
  });

  // The deadline's timer must REF the loop while the call is pending and be cleared when the call
  // ends. Both halves are watched from outside this process, because that is where they break:
  // a pending promise whose only wake-up is an unref'd timer is abandoned the moment the loop
  // drains (the failure CI reports on Node 18, 20 and 22), and a timer nobody cleared keeps a
  // finished process alive. Each case runs one real tool call in a child of this process, so what
  // it observes is the process' own exit, never an internal of the tool.
  test('a pending call holds the loop open until the deadline settles it', () => {
    const agentRoot = scratchRoot();
    const script = [
      `const TOOL = require(${JSON.stringify(TOOL_FILE)});`,
      'const tool = TOOL.createImageGenerateTool({',
      '  deadlineMs: 200,',
      '  localBinding: null,',
      `  env: { PI_CODING_AGENT_DIR: ${JSON.stringify(agentRoot)} },`,
      // The login never answers, so the deadline is the only thing that can settle this call.
      '  resolveAuth: (_ctx, signal) => new Promise((_resolve, reject) => {',
      "    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });",
      '  }),',
      '});',
      `const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'session-1' }, modelRegistry: { getProviderAuthStatus: (id) => (id === 'openai-codex' ? { configured: true, source: 'stored' } : {}), isUsingOAuth: () => true } };`,
      "tool.execute('call-1', { prompt: 'a red fox' }, undefined, undefined, ctx)",
      '  .then((result) => { process.stdout.write(result.content[0].text); });',
    ].join('\n');
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
    assert.equal(child.signal, null, 'the call settles on its own; the child is never killed');
    assert.equal(child.status, 0);
    assertSameText(
      child.stdout,
      'image_generate timed out after 200 ms, the login included; nothing was saved and nothing is retried.',
      'the answer the pending call settles with',
    );
  });

  test('a finished call leaves no live timer, so its process exits on its own', () => {
    const agentRoot = scratchRoot();
    const script = [
      `const TOOL = require(${JSON.stringify(TOOL_FILE)});`,
      'const tool = TOOL.createImageGenerateTool({',
      // Far longer than this test waits: only a deadline the finished call cleared lets it exit.
      '  deadlineMs: 60000,',
      '  localBinding: null,',
      `  env: { PI_CODING_AGENT_DIR: ${JSON.stringify(agentRoot)} },`,
      "  resolveAuth: async () => ({ accessToken: 'token-value', accountId: 'acct_1' }),",
      `  requestImage: async () => ({ bytes: Buffer.from(${JSON.stringify(pngBytes().toString('base64'))}, 'base64') }),`,
      '});',
      `const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'session-1' }, modelRegistry: { getProviderAuthStatus: (id) => (id === 'openai-codex' ? { configured: true, source: 'stored' } : {}), isUsingOAuth: () => true } };`,
      "tool.execute('call-1', { prompt: 'a red fox' }, undefined, undefined, ctx)",
      '  .then((result) => { process.stdout.write(result.details.path); });',
    ].join('\n');
    const started = Date.now();
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
    const elapsed = Date.now() - started;
    assert.equal(child.signal, null, 'the timer is cleared, so nothing holds the finished process open');
    assert.equal(child.status, 0);
    assert.ok(elapsed < 30000, `the process exits well before the 60 s deadline it armed (took ${elapsed} ms)`);
    assert.equal(fs.existsSync(child.stdout), true, 'the call reported the image it saved');
  });
});

// The independent verifier's public-boundary regression: the REAL credential resolver
// (`lib/image-generation/auth.ts`) and the REAL transport (`lib/image-generation/subscription.ts`)
// behind the tool, with Pi's provider registry and `fetch` as the only fakes. Nothing below injects
// `resolveAuth` or `requestImage`, so what these cases observe is the shipped wiring: which provider
// is asked, how often, whether anything leaves the process at all, and the exact sentence the person
// reads. The credential is sent once, to the one fixed route, and only to the `codex-images` login.
describe('the tool fails closed or sends the Codex credential exactly once', () => {
  const ACCOUNT_CLAIM = 'https://api.openai.com/auth';
  const ENDPOINT = 'https://chatgpt.com/backend-api/codex/responses';
  const ACCOUNT_ID = 'acct-boundary-1';
  // The one token shape the resolver accepts: a JWT carrying the account claim. The second shape
  // is the same token with the claim removed.
  const claim = (claims) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${Buffer.from('sig').toString('base64url')}`;
  const ACCESS_TOKEN = claim({ sub: 'user-1', [ACCOUNT_CLAIM]: { chatgpt_account_id: ACCOUNT_ID } });
  const CLAIMLESS_TOKEN = claim({ sub: 'user-1' });
  const IMAGE_RESULT = pngBytes().toString('base64');

  // Pi's registry, faked: every provider id it is asked about is recorded. T26 (S15) reads the LOCAL
  // status of each provider to resolve the selection, so `openai-codex` answers as the OAuth login it
  // is; the CREDENTIAL reads stay the ones that say which login was really used.
  function registry({ apiKey, source, throws, configured }: any) {
    const asked = [];
    const authReads = [];
    const statusReads = [];
    return {
      asked,
      authReads,
      statusReads,
      getProviderAuth(provider) {
        asked.push(provider);
        authReads.push(provider);
        if (throws !== undefined) return Promise.reject(throws);
        return Promise.resolve({ auth: { apiKey }, source });
      },
      getProviderAuthStatus(provider) {
        statusReads.push(provider);
        // S32: Pi's real shape, and never an `oauth` source.
        return configured ? { configured: true, source: 'stored' } : { configured: false, source: 'stored' };
      },
      isUsingOAuth: usesOAuth(),
    };
  }

  // Which login was asked for its CREDENTIAL, and only that one. The `openai-codex` status read is the
  // resolution's local readiness read, not a credential: no second provider's credential is ever
  // resolved, so the `openai-codex` account login is never read on any of these paths.
  function assertOnlyProvider(modelRegistry) {
    assert.deepEqual([...new Set(modelRegistry.authReads)], ['codex-images'],
      'the only provider whose credential is read is the image login Pi offers');
    assert.deepEqual(modelRegistry.authReads, ['codex-images'], 'and its credential is read once');
  }

  // The one outbound seam: `fetch` is faked and every call is recorded.
  function stubFetch(answer) {
    const calls = [];
    const impl = async (url, init) => {
      calls.push({ url, init });
      return answer;
    };
    return { impl, calls };
  }

  function sseBody(events) {
    const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
    return { async *[Symbol.asyncIterator]() { yield Buffer.from(text, 'utf8'); } };
  }

  const completedImage = () => ({
    status: 200,
    body: sseBody([
      { type: 'response.output_item.done', item: { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: IMAGE_RESULT } },
      { type: 'response.completed', response: { id: 'resp_1', status: 'completed' } },
    ]),
  });

  // The credential's placement, asserted the same way on every path that sends one.
  function assertOneCredentialSend(calls, expectedToken) {
    assert.equal(calls.length, 1, 'the credential is sent by exactly one request');
    const [{ url, init }] = calls;
    assert.equal(url, ENDPOINT, 'and only to the one fixed route');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization === `Bearer ${expectedToken}`, true, 'the credential is a Bearer token');
    assert.equal(init.headers['chatgpt-account-id'], ACCOUNT_ID, 'beside the account id the token claims');
    assert.deepEqual(
      Object.entries(init.headers).filter(([, value]: any) => value.includes(expectedToken)).map(([name]) => name),
      ['authorization'],
      'no second header carries it',
    );
    assert.equal(JSON.stringify(init.body).includes(expectedToken), false, 'and the body carries neither the token nor the account');
    assert.equal(JSON.stringify(init.body).includes(ACCOUNT_ID), false);
  }

  // Nothing an adapter knows reaches the person: not its sentence, not the token, not the account,
  // not the host's own error text.
  function assertNoAdapterText(answer, extra = []) {
    for (const secret of [
      ACCESS_TOKEN,
      CLAIMLESS_TOKEN,
      ACCOUNT_ID,
      'Image login required',
      'The Codex login Pi holds could not be resolved',
      'does not identify a ChatGPT subscription account',
      'The ChatGPT subscription login was rejected',
      'registry-internal-detail',
      ...extra,
    ]) {
      assert.equal(answer.includes(secret), false, 'the answer never carries that text');
    }
  }

  test('a resolved Codex OAuth token becomes one request and one image', async () => {
    const agentRoot = scratchRoot();
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assertOnlyProvider(modelRegistry);
    assertOneCredentialSend(fetched.calls, ACCESS_TOKEN);
    assert.equal(
      JSON.parse(fetched.calls[0].init.body).model,
      'gpt-6-astra',
      'the default pick keeps the observed body byte for byte',
    );
    assert.deepEqual(fs.readFileSync(result.details.path), pngBytes(), 'the saved original is the image the stream carried');
    assert.equal(result.content[1].mimeType, 'image/png');
    assertNoAdapterText(textOf(result));
  });

  test('a stored codex routing model is asked for in that routing model', async () => {
    const agentRoot = scratchRoot();
    // S15: `codex` is the selected provider and its own model is remembered under its own key, so the
    // legacy provider-qualified spelling is exercised too.
    writeImageSettings(agentRoot, { provider: 'codex', codexModel: 'gpt-6.2-sol' });
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError === true, false, 'the tool answers instead of refusing');
    assertOnlyProvider(modelRegistry);
    assertOneCredentialSend(fetched.calls, ACCESS_TOKEN);
    assert.equal(
      JSON.parse(fetched.calls[0].init.body).model,
      'gpt-6.2-sol',
      'the subscription body asks for the routing model that was picked',
    );
    assert.equal(result.details.model, 'codex:gpt-6.2-sol');
    assertTextMatches(textOf(result), /^image_generate · codex:gpt-6\.2-sol · image\/png · \d+ bytes/);
    assert.deepEqual(fs.readFileSync(result.details.path), pngBytes(), 'the image is saved like any other');
  });

  test('a blank subscription credential names the image login\'s own remedy, and sends nothing', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'codex', codexModel: 'gpt-6.2-sol' });
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ apiKey: '', source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    // The image login is PRESENT but unusable, so the remedy is renewing it: the stored account
    // login is not offered in a state this call never read it in.
    assertSameText(
      textOf(result),
      'image generation needs its image login renewed. Run /login codex-images again and retry; no other billing is used.',
      'the readiness and login rules of the subscription are unchanged',
    );
    assertTextOmits(textOf(result), /\/login openai-codex/, 'and the account login is not offered here');
    assertOnlyProvider(modelRegistry);
    assert.equal(fetched.calls.length, 0, 'not one byte leaves the process');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'and no directory is opened');
    assertNoAdapterText(textOf(result));
  });

  test('a source that is not the literal OAuth string fails closed with nothing sent', async () => {
    const expected = 'image generation needs its image login renewed. Run /login codex-images again and retry; no other billing is used.';
    for (const source of ['OAuth ', ' oauth', 'oauth', 'oAuth']) {
      const agentRoot = scratchRoot();
      const fetched = stubFetch(completedImage());
      const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source, configured: true });
      const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

      const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
      assert.equal(result.isError, true, JSON.stringify(source));
      assertSameText(textOf(result), expected, JSON.stringify(source));
      assertTextOmits(textOf(result), /\/login openai-codex/, `${JSON.stringify(source)}: the account login is not offered`);
      assert.deepEqual(result.details, {});
      assertOnlyProvider(modelRegistry);
      assert.equal(fetched.calls.length, 0, `${JSON.stringify(source)}: not one byte leaves the process`);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], `${JSON.stringify(source)}: no directory is opened`);
      assertNoAdapterText(textOf(result), [source]);
    }
  });

  test('a resolver that throws is sanitized into the re-login sentence, with nothing sent', async () => {
    const agentRoot = scratchRoot();
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ throws: new Error('registry-internal-detail'), configured: true });
    const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation needs its image login renewed. Run /login codex-images again and retry; no other billing is used.');
    assertOnlyProvider(modelRegistry);
    assert.equal(fetched.calls.length, 0, 'nothing is sent');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'and no directory is opened');
    assertNoAdapterText(textOf(result));
  });

  test('a token without the account claim fails closed as no account, with nothing sent', async () => {
    const agentRoot = scratchRoot();
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ apiKey: CLAIMLESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    assertSameText(
      textOf(result),
      'image generation cannot use the stored token: it carries no subscription account. Run /login codex-images again and retry; no other billing is used. Nothing was sent.',
    );
    assertOnlyProvider(modelRegistry);
    assert.equal(fetched.calls.length, 0, 'no account is borrowed and nothing is sent');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'and no directory is opened');
    assertNoAdapterText(textOf(result));
  });

  test('a rejected request is sent once with the one credential and never retried', async () => {
    const agentRoot = scratchRoot();
    const fetched = stubFetch({ status: 401, body: sseBody([]) });
    const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ env: { PI_CODING_AGENT_DIR: agentRoot }, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), 'image generation was rejected. Run /login codex-images again and retry; no other billing is used.');
    assertOnlyProvider(modelRegistry);
    assertOneCredentialSend(fetched.calls, ACCESS_TOKEN);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the reserved placeholder is gone');
    assertNoAdapterText(textOf(result));
  });
});

describe('the extension registers it inside the shell API gate, outside the switches', () => {
  // The login lives in a Pi provider, so only a host that can register one gets the tool:
  // this is the fixture override that makes the image half observable, exactly like a
  // real Pi host.
  test('with no published shell API NOTHING registers, the image login and tool included', async () => {
    delete globalThis[SHELL_SLOT];
    const providers = [];
    const { tools, commands, hooks } = await loadExtension({ registerProvider: (provider) => providers.push(provider) }, { shellApi: false });
    assert.deepEqual([...tools.keys()], [], 'no registration without a compatible shell API');
    assert.deepEqual([...commands.keys()], [], 'not even a command');
    assert.deepEqual(providers, [], 'the same gate holds the login entry');
    assert.deepEqual(hooks, [], 'and no hook');
  });

  test('every module switch off still leaves the image tool', async () => {
    const shell = defaultShellApi();
    shell.api.createStore = () => ({
      get: (key) => (key === 'modules' ? { codegraph: false, worktrees: false, skills: false } : undefined),
      set: () => {},
      delete: () => {},
    });
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shell.api;
    try {
      const { tools } = await loadExtension({});
      assert.deepEqual([...tools.keys()], ['image_generate', 'video_assets', 'video_compose'], 'Worktrees+ Off does not take image generation away');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });

  // image-generation T17 (S14) as amended by the S14 regression: the login is an entry in Pi's OWN
  // `/login` menu, so a host that never had `registerProvider` cannot list it. Such a host keeps the
  // tool — there is no half to register, and the account login Pi already stores is all there is.
  test('a host without a provider registry still gets the image tool', async () => {
    delete globalThis[SHELL_SLOT];
    const { tools } = await loadExtension({});
    assert.deepEqual([...tools.keys()].sort(), expectedAgentTools(['image_generate', 'video_assets', 'video_compose', 'worktree_create', 'worktree_list']),
      'the tool needs no provider registration to load, beside the four native CodeGraph tools wherever the CLI is installed');
  });

  // image-generation T17 (S14), amended for the CONFIRMED Pi 1.8 contract: the factory has no
  // registry, a factory `registerProvider` is queued and applied blindly (a duplicate id silently
  // merges/overwrites another extension’s provider), `unregisterProvider` deletes entries without an
  // owner check, and a deferred flush failure is not observable from the factory. So the factory
  // writes the TOOL only, and the login entry is registered by ONE session_start event, where
  // `ctx.modelRegistry.getProvider(id)` can be asked synchronously before anything is written.
  //
  // The image handler is never identified by its source: every session_start handler is run, and the
  // observation is what the host was asked to register.
  async function loadAndStart(pi, modelRegistry) {
    const providers = [];
    const removed = [];
    const loaded = await loadExtension({
      registerProvider: (provider) => providers.push(provider),
      // Pi 1.8 removes any id without an owner check, so this package must never call it.
      unregisterProvider: (id) => removed.push(id),
      ...pi,
    });
    for (const [event, handler] of loaded.hooks) {
      if (event !== 'session_start') continue;
      try {
        handler({ reason: 'startup' }, { modelRegistry });
      } catch {
        // Another unit’s session handler may need a fuller ctx; only this package’s is measured.
      }
    }
    return { ...loaded, providers, removed };
  }

  // The image login handler is identified by BEHAVIOUR, never by source text and never by "a
  // session_start exists": every session_start handler is run against a registry that reports no
  // login, and only the handler that WRITES `codex-images` is counted. `atFactory` is likewise direct
  // evidence about the factory — what the host was asked to register before any event fired.
  async function imageLoginHandlerCount(pi) {
    const writes = [];
    const loaded = await loadExtension({
      registerProvider: (provider) => writes.push(provider),
      unregisterProvider: () => {},
      ...pi,
    });
    const atFactory = writes.length;
    let handlers = 0;
    for (const [event, handler] of loaded.hooks) {
      if (event !== 'session_start') continue;
      const before = writes.length;
      try {
        handler({ reason: 'startup' }, { modelRegistry: { getProvider: () => undefined } });
      } catch {
        // Another unit’s handler; only this package’s write is counted.
      }
      if (writes.slice(before).some((written) => written.id === 'codex-images')) handlers += 1;
    }
    return { atFactory, handlers, writes };
  }

  test('the factory writes the tool and never a provider, and attaches the login event', async () => {
    delete globalThis[SHELL_SLOT];
    const providers = [];
    const { tools, commands } = await loadExtension({
      registerProvider: (provider) => providers.push(provider.id),
    });
    assert.deepEqual([...tools.keys()].sort(), expectedAgentTools(['image_generate', 'video_assets', 'video_compose', 'worktree_create', 'worktree_list']),
      'the tool is registered at the factory, exactly once, beside the four native CodeGraph tools wherever the CLI is installed');
    assert.deepEqual(providers, [], 'and no provider is: a queued factory write would land blind');
    assert.equal(commands.has('login'), false, 'this package adds no command');
    // A separate load: the count below needs a host whose writes it can observe per handler.
    const counted = await imageLoginHandlerCount({});
    assert.equal(counted.atFactory, 0, 'the factory wrote no provider on this load either');
    assert.equal(counted.handlers, 1, 'and exactly ONE image login handler — not merely some session_start');
  });

  test('session start registers the native auth-only login once, when that id is absent', async () => {
    delete globalThis[SHELL_SLOT];
    const toolNames = [];
    const first = await loadAndStart({ registerTool: (entry) => toolNames.push(entry.name) }, { getProvider: () => undefined });
    assert.deepEqual(toolNames.filter((name) => name === 'image_generate'), ['image_generate'],
      'the tool registers once at the factory, and the session event registers no second one');
    const codex = first.providers.filter((provider) => provider !== null && typeof provider === 'object' && provider.id === 'codex-images');
    assert.equal(codex.length, 1, 'exactly one native login entry, at the first session start');
    assert.equal(codex[0].name, 'Codex Images (ChatGPT subscription)');
    assert.deepEqual(codex[0].getModels(), [], 'auth-only: it declares no chat model');
    // WHO DOES WHAT, asserted precisely. Pi owns the MENU: the entry reaches it through the host's own
    // `registerProvider` recorder above, and Pi lists it by this `id`/`name`. THIS PACKAGE owns the OAuth
    // exchange, including the loopback callback: the registered provider carries this package's own
    // entry points (named functions from lib/image-generation/auth.ts — the fixture loads a fresh module
    // instance per load, so the names and the shape are the identity that survives) and its authorize URL
    // sends the browser to the loopback redirect this package serves, not to a Pi callback.
    assert.deepEqual(Object.keys(codex[0].auth.oauth).sort(), ['isSubscription', 'login', 'loginLabel', 'name', 'refresh', 'toAuth'],
      'the whole OAuth shape this package builds, and nothing a host would add');
    assert.equal(codex[0].auth.oauth.login.name, 'loginImageAuth',
      'the login entry point is this package’s own loopback flow, not a host callback');
    assert.equal(codex[0].auth.oauth.refresh.name, 'refreshImageAuth', 'and so is the refresh');
    assert.equal(codex[0].auth.oauth.toAuth.name, 'toAuth', 'and the request projection');
    assert.equal(codex[0].auth.oauth.name, AUTH.OAUTH_NAME, 'under the login label this package declares');
    assert.equal(codex[0].auth.oauth.loginLabel, AUTH.LOGIN_LABEL, 'which Pi shows in its menu');
    assert.equal(codex[0].auth.oauth.isSubscription, true, 'and Pi reads it as a subscription login');
    const authorize = new URL(AUTH.buildAuthorizeUrl({ challenge: 'challenge', state: 'state' }));
    assert.equal(authorize.origin + authorize.pathname, AUTH.AUTHORIZE_URL, 'the flow starts at the one fixed provider');
    assert.equal(authorize.searchParams.get('redirect_uri'), AUTH.REDIRECT_URI,
      'and returns to the loopback redirect this package serves');
    assert.equal(authorize.searchParams.get('client_id'), AUTH.CLIENT_ID, 'with this package’s own OAuth client');
    assert.equal(AUTH.REDIRECT_URI, 'http://localhost:1455/auth/callback', 'at its fixed address');
    assert.equal(AUTH.CALLBACK_AUTHORITY, 'localhost:1455', 'and its fixed authority, checked on every request');
    assert.equal(typeof codex[0].stream, 'function', 'and the streaming entry points are this package’s refusals');
    assert.deepEqual(first.removed, [], 'nothing is removed');
  });

  test('a repeated session sees the entry it registered and writes nothing', async () => {
    delete globalThis[SHELL_SLOT];
    const providers = [];
    const { hooks } = await loadExtension({ registerProvider: (provider) => providers.push(provider) });
    const absent = { getProvider: () => undefined };
    const seeing = { getProvider: (id) => (id === 'codex-images' ? { id } : undefined) };
    for (const registry of [absent, seeing, absent, seeing]) {
      for (const [event, handler] of hooks) {
        if (event !== 'session_start') continue;
        try {
          handler({ reason: 'startup' }, { modelRegistry: registry });
        } catch {
          // Another unit’s handler; only this package’s writes are counted.
        }
      }
    }
    assert.equal(providers.filter((provider) => provider.id === 'codex-images').length, 2,
      'one registration per event that could not show the id, and none while it is there');
  });

  test('a known owner or an unreadable registry is left alone: nothing written, nothing removed', async () => {
    delete globalThis[SHELL_SLOT];
    const cases = [
      ['another extension already registered it', { getProvider: (id) => ({ id }) }],
      ['a composed provider serves it', { getProvider: () => ({ models: [] }) }],
      ['the lookup throws', { getProvider: () => { throw new Error('registry-internal-detail'); } }],
      ['the registry exposes no lookup', {}],
      ['no registry at all', undefined],
    ];
    for (const [label, modelRegistry] of cases) {
      const run = await loadAndStart({}, modelRegistry);
      assert.deepEqual(run.providers, [], `${label}: nothing is registered`);
      assert.deepEqual(run.removed, [], `${label}: and nothing is removed`);
    }
  });

  test('a host with no lifecycle or provider API keeps the tool on the stored account login', async () => {
    delete globalThis[SHELL_SLOT];
    const { tools } = await loadExtension({ on: undefined, registerProvider: undefined });
    assert.equal(tools.has('image_generate'), true, 'the fallback serves the tool here, per S14');
  });

  test('a refused tool attaches no login event', async () => {
    delete globalThis[SHELL_SLOT];
    const run = await loadAndStart({
      registerTool: () => {
        throw new Error('this host refuses the tool');
      },
    }, { getProvider: () => undefined });
    assert.equal(run.tools.has('image_generate'), false, 'the tool never registered');
    assert.deepEqual(run.providers, [], 'and no login event was attached for it');
    assert.deepEqual(run.removed, [], 'and nothing is removed');
    // The count, not a proxy: with the tool refused there is no image login handler at all, while the
    // same load that keeps the tool has exactly one.
    const refused = await imageLoginHandlerCount({
      registerTool: () => {
        throw new Error('this host refuses the tool');
      },
    });
    assert.equal(refused.handlers, 0, 'no image login handler is attached to a refused tool');
    const kept = await imageLoginHandlerCount({});
    assert.equal(kept.handlers, 1, 'and the same load that keeps the tool attaches exactly one');
  });

  test('the registered tool keeps the module declaration', async () => {
    delete globalThis[SHELL_SLOT];
    const { tools } = await loadExtension({});
    const registered = tools.get('image_generate');
    const moduleTool = TOOL.createImageGenerateTool({});
    assert.equal(registered.label, moduleTool.label);
    assert.deepEqual(registered.parameters, moduleTool.parameters);
    assert.equal(typeof registered.execute, 'function');
  });
});

// T32 (S30): `background` and `outputFormat` are per-call options over the settings block, they are
// dispatched only where the route's wire really carries them, and the answer says honestly what the
// SAVED header proves about alpha. The route capabilities live in `providers/index.ts`, so a route
// that cannot do it is refused BEFORE anything is sent or written.
describe('T32 (S30): the two output options, and the header the answer is read from', () => {
  const TRANSPARENT_UNSUPPORTED = 'image_generate cannot make a transparent background on this provider: generate on a flat key colour (default #FF00FF) with `background` omitted and run scripts/key_to_alpha.py from the image-generation skill. Nothing was sent.';
  const TRANSPARENT_JPEG = 'image_generate cannot put a transparent background in a jpeg: use png or webp. Nothing was sent.';
  const ALPHA_ABSENT_WARNING = 'The file has no alpha channel although a transparent background was requested; run scripts/asset_report.py before using it.';
  const ALPHA_PRESENT_NOTE = 'The header of this file carries an alpha channel; only scripts/asset_report.py can prove that a pixel is actually transparent.';

  // A PNG whose IHDR says RGB (colour type 2): a real header with no alpha channel, and the bytes the
  // warning case needs. The fixture's CRCs are never read by the tool's header check.
  function rgbPng() {
    const bytes = pngBytes();
    bytes[25] = 2;
    return bytes;
  }

  // The extended WyP the openai wire answers when `output_format: webp` is asked for: one VP8X chunk
  // whose alpha flag is set, so the header read has something true to say.
  function webpBytes({ alpha = true } = {}) {
    const payload = Buffer.alloc(10);
    payload[0] = alpha ? 0x10 : 0x00;
    const length = Buffer.alloc(4);
    length.writeUInt32LE(payload.length, 0);
    const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), Buffer.from('VP8X', 'latin1'), length, payload]);
    const header = Buffer.alloc(8);
    header.write('RIFF', 0, 'latin1');
    header.writeUInt32LE(body.length, 4);
    return Buffer.concat([header, body]);
  }

  function jpegBytes() {
    return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
  }

  // A READY external provider, from Pi's own local status and its own key: `google` and `openai` are
  // dispatched over their wires, `openrouter` through Pi's generateImages.
  function readyProvider(id, { models = [], generated = [] } = {}) {
    const calls = { auth: 0, generateImages: [] };
    return {
      calls,
      getProviderAuthStatus: (provider) => (provider === id ? { configured: true, source: 'environment' } : {}),
      isUsingOAuth: usesOAuth(),
      getProviderAuth: async () => {
        calls.auth += 1;
        return { source: 'ENVIRONMENT', auth: { apiKey: 'synthetic-key' } };
      },
      getModelsOfType: (type) => (type === 'image' ? models : []),
      generateImages: async (model, request, options) => {
        calls.generateImages.push({ model, request, options });
        return { stopReason: 'stop', output: generated };
      },
    };
  }

  const storyCtx = (registry) => ({ ...sessionCtx(), modelRegistry: registry });
  const AUX_FORMAT = 'image_generate cannot produce webp on this provider: it returns png. Nothing was sent.';

  test('the stored values are used when the call omits them, and the parameter wins when given', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'codex', background: 'transparent', outputFormat: 'webp' });
    const { tool, seen } = makeTool({
      agentRoot,
      requestImage: async (request) => {
        seen.request += 1;
        seen.payloads.push(request);
        return { bytes: request.outputFormat === 'webp' ? webpBytes() : pngBytes() };
      },
    });

    const stored = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(stored.isError, true, textOf(stored));
    assert.equal(seen.payloads[0].background, 'transparent', 'the stored background is what the call sends');
    assert.equal(seen.payloads[0].outputFormat, 'webp', 'and the stored format');
    assert.equal(stored.details.background, 'transparent');
    assert.equal(stored.details.outputFormat, 'webp');
    assert.match(stored.details.path, /\.webp$/, 'the saved extension is the format the bytes are');
    assert.equal(stored.content[1].mimeType, 'image/webp');
    assert.equal(stored.details.alpha, 'present', 'and the header read says the file carries alpha');
    assert.ok(textOf(stored).includes(ALPHA_PRESENT_NOTE), 'the present answer never claims a transparent pixel');

    const given = await run(tool, { prompt: 'a grey fox', background: 'opaque', outputFormat: 'png' });
    assert.notEqual(given.isError, true, textOf(given));
    assert.equal(seen.payloads[1].background, 'opaque', 'the parameter beats the stored value');
    assert.equal(seen.payloads[1].outputFormat, 'png');
    assert.match(given.details.path, /\.png$/);
  });

  test('a file the header says has no alpha is still saved and returned, with the warning and its path', async () => {
    let requests = 0;
    const { tool } = makeTool({ requestImage: async () => { requests += 1; return { bytes: rgbPng() }; } });
    const result = await run(tool, { prompt: 'a red fox', background: 'transparent', outputFormat: 'png' });
    assert.equal(result.isError === true, false, 'it cost a request, so the image is returned');
    assert.equal(requests, 1);
    assert.equal(result.details.alpha, 'absent');
    assert.deepEqual(fs.readFileSync(result.details.path), rgbPng(), 'and the file really holds the image');
    assert.ok(textOf(result).includes(`${ALPHA_ABSENT_WARNING} The file is at ${result.details.path}.`),
      'the warning names the state and the path');
    assert.equal(textOf(result).includes(ALPHA_PRESENT_NOTE), false, 'and nothing claims alpha here');
  });

  test('transparent with jpeg is refused on a native-alpha route, with nothing sent and nothing written', async () => {
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'a red fox', background: 'transparent', outputFormat: 'jpeg' });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), TRANSPARENT_JPEG);
    assert.equal(seen.request, 0, 'nothing is sent');
    assert.equal(seen.auth, 0, 'not even the login is resolved');
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], 'no directory is opened');
    assert.deepEqual(result.details, {});
  });

  test('transparent on a route without native alpha is refused with the key-colour remedy, and no route is swapped', async () => {
    for (const provider of ['google', 'openrouter']) {
      const agentRoot = scratchRoot();
      writeImageSettings(agentRoot, { provider });
      let fetchCalls = 0;
      const registry = readyProvider(provider, {
        models: provider === 'openrouter' ? [{ provider, id: 'someone/image', name: 'Image', type: 'image', input: ['text'] }] : [],
        generated: [{ type: 'image', data: pngBytes().toString('base64'), mimeType: 'image/png' }],
      });
      const { tool } = makeTool({
        agentRoot,
        fetchImpl: async () => {
          fetchCalls += 1;
          return jsonAnswer(200, { generatedImages: [] });
        },
      });
      const result = await run(tool, { prompt: 'a red fox', background: 'transparent' }, { ctx: storyCtx(registry) });
      assert.equal(result.isError, true, provider);
      assertSameText(textOf(result), TRANSPARENT_UNSUPPORTED);
      assert.equal(fetchCalls, 0, `${provider}: nothing is sent`);
      assert.equal(registry.calls.auth, 0, `${provider}: no credential is resolved`);
      assert.deepEqual(registry.calls.generateImages, [], `${provider}: Pi never generates`);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), [], `${provider}: no directory is opened`);
      assert.equal(storedBlock(agentRoot).provider, provider, 'the stored provider is left exactly as it was');
    }
  });

  test('opaque and auto are accepted on a route whose wire has no such option, and simply not sent', async () => {
    for (const background of ['opaque', 'auto']) {
      const agentRoot = scratchRoot();
      writeImageSettings(agentRoot, { provider: 'google' });
      const sent = [];
      const registry = readyProvider('google');
      const { tool } = makeTool({
        agentRoot,
        fetchImpl: async (url, init) => {
          sent.push({ url, init });
          return jsonAnswer(200, { generatedImages: [{ image: { imageBytes: pngBytes().toString('base64'), mimeType: 'image/png' } }] });
        },
      });
      const result = await run(tool, { prompt: 'a red fox', background }, { ctx: storyCtx(registry) });
      assert.notEqual(result.isError, true, `${background}: ${textOf(result)}`);
      const body = JSON.parse(sent[0].init.body);
      assert.equal(body.background, undefined, `${background}: the google wire has no background option, so none is sent`);
      assert.equal(body.imageGenerationConfig.outputFormat, undefined, 'and no format either: it returns png');
      assert.equal(result.details.background, background, 'the answer still says what was asked for');
      assert.equal(result.details.outputFormat, 'png', 'and the format the file really is');
    }

    // The hosted route accepts both too, and hands Pi's own generateImages neither of them.
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openrouter' });
    const registry = readyProvider('openrouter', {
      models: [{ provider: 'openrouter', id: 'someone/image', name: 'Image', type: 'image', input: ['text'] }],
      generated: [{ type: 'image', data: pngBytes().toString('base64'), mimeType: 'image/png' }],
    });
    const { tool } = makeTool({ agentRoot });
    const hosted = await run(tool, { prompt: 'a red fox', background: 'opaque', outputFormat: 'png' }, { ctx: storyCtx(registry) });
    assert.notEqual(hosted.isError, true, textOf(hosted));
    assert.deepEqual(registry.calls.generateImages[0].request.input, [{ type: 'text', text: 'a red fox' }], 'only the prompt reaches Pi');
    assert.deepEqual(registry.calls.generateImages[0].options, {}, 'and no output option is passed as a generation option');
    assert.equal(hosted.details.background, 'opaque');
    assert.equal(hosted.details.outputFormat, 'png');
  });

  test('an outputFormat a route cannot produce is refused before anything is sent', async () => {
    for (const provider of ['google', 'openrouter']) {
      const agentRoot = scratchRoot();
      writeImageSettings(agentRoot, { provider });
      const registry = readyProvider(provider, {
        models: provider === 'openrouter' ? [{ provider, id: 'someone/image', name: 'Image', type: 'image', input: ['text'] }] : [],
      });
      const { tool, seen } = makeTool({ agentRoot });
      const result = await run(tool, { prompt: 'a red fox', outputFormat: 'webp' }, { ctx: storyCtx(registry) });
      assert.equal(result.isError, true, provider);
      assertSameText(textOf(result), AUX_FORMAT);
      assert.equal(seen.request, 0);
      assert.deepEqual(registry.calls.generateImages, []);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });

  // Reference images: one optional array in a static schema. The route decides at call time and a
  // route that cannot read them refuses BEFORE anything is sent, because ignoring them would spend
  // quota on an image that silently lacks what the caller asked to edit.
  const REFERENCES_INVALID = 'image_generate takes `referencedImagePaths` as one to five non-empty path strings. Nothing was sent.';
  const REFERENCES_UNSUPPORTED = 'image_generate cannot use reference images on this provider: only the ChatGPT subscription, the `openai` images wire and an openrouter model that accepts image input can; choose one with /image-generation. Nothing was sent.';
  const REFERENCE_UNREADABLE = 'image_generate could not read a referenced image: each path must be a regular png, jpeg or webp file. Nothing was sent.';
  const REFERENCE_TOO_LARGE = 'image_generate takes reference images of at most 20 MiB each and 50 MiB together. Nothing was sent.';

  function writeReference(dir, name, bytes) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    return file;
  }

  test('the subscription route carries the reference images, read from the call\'s cwd, as bytes with their real MIME', async () => {
    const agentRoot = scratchRoot();
    const work = scratchRoot();
    writeReference(work, 'cat.png', pngBytes());
    const absolute = writeReference(work, 'dog.webp', webpBytes());
    const { tool, seen } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'put a hat on it', referencedImagePaths: ['cat.png', absolute] }, { ctx: sessionCtx(SESSION_ID, work) });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.request, 1);
    assert.deepEqual(seen.payloads[0].images, [
      { mimeType: 'image/png', base64: pngBytes().toString('base64') },
      { mimeType: 'image/webp', base64: webpBytes().toString('base64') },
    ]);
  });

  test('a call without references sends no images key at all', async () => {
    const { tool, seen } = makeTool({ agentRoot: scratchRoot() });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal('images' in seen.payloads[0], false);
  });

  test('referencedImagePaths that is not one to five non-empty strings is refused with one fixed sentence', async () => {
    for (const bad of ['cat.png', [], ['a', 'b', 'c', 'd', 'e', 'f'], [''], [7], ['  ']]) {
      const agentRoot = scratchRoot();
      const { tool, seen } = makeTool({ agentRoot });
      const result = await run(tool, { prompt: 'a red fox', referencedImagePaths: bad });
      assert.equal(result.isError, true, JSON.stringify(bad));
      assertSameText(textOf(result), REFERENCES_INVALID);
      assert.equal(seen.request, 0);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });

  test('a reference that is missing, not an image or too large is refused before anything is sent or written', async () => {
    const work = scratchRoot();
    const notImage = writeReference(work, 'notes.png', Buffer.from('plain text pretending'));
    const cases: any[] = [
      [[path.join(work, 'missing.png')], REFERENCE_UNREADABLE, {}],
      [[work], REFERENCE_UNREADABLE, {}],
      [[notImage], REFERENCE_UNREADABLE, {}],
      [[writeReference(work, 'big.png', pngBytes())], REFERENCE_TOO_LARGE, { io: { referenceSize: () => 20 * 1024 * 1024 + 1 } }],
    ];
    for (const [paths, sentence, overrides] of cases) {
      const agentRoot = scratchRoot();
      const { tool, seen } = makeTool({ agentRoot, ...overrides });
      const result = await run(tool, { prompt: 'a red fox', referencedImagePaths: paths });
      assert.equal(result.isError, true, sentence);
      assertSameText(textOf(result), sentence);
      assert.equal(seen.request, 0);
      assert.equal(seen.auth, 0, 'not even the login is resolved');
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });

  test('five references of 11 MiB each exceed the 50 MiB total', async () => {
    const work = scratchRoot();
    const files = ['a', 'b', 'c', 'd', 'e'].map((name) => writeReference(work, `${name}.png`, pngBytes()));
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({ agentRoot, io: { referenceSize: () => 11 * 1024 * 1024 } });
    const result = await run(tool, { prompt: 'a red fox', referencedImagePaths: files });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), REFERENCE_TOO_LARGE);
    assert.equal(seen.request, 0);
  });

  test('the bytes read are counted against the same budget, not the size the stat reported', async () => {
    const work = scratchRoot();
    const file = writeReference(work, 'grows.png', pngBytes());
    const grown = Buffer.alloc(20 * 1024 * 1024 + 1);
    pngBytes().copy(grown);
    const agentRoot = scratchRoot();
    const { tool, seen } = makeTool({ agentRoot, io: { referenceSize: () => pngBytes().length, readReference: () => grown } });
    const result = await run(tool, { prompt: 'a red fox', referencedImagePaths: [file] });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), REFERENCE_TOO_LARGE);
    assert.equal(seen.request, 0);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
  });

  test('a matching signature with no image behind it is not a reference this tool sends', async () => {
    const work = scratchRoot();
    const truncated = writeReference(work, 'truncated.png', pngBytes().subarray(0, 8));
    const headerOnly = writeReference(work, 'header-only.png', Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const agentRoot = scratchRoot();
    for (const file of [truncated, headerOnly]) {
      const { tool, seen } = makeTool({ agentRoot });
      const result = await run(tool, { prompt: 'a red fox', referencedImagePaths: [file] });
      assert.equal(result.isError, true);
      assertSameText(textOf(result), REFERENCE_UNREADABLE);
      assert.equal(seen.request, 0);
    }
  });

  test('google refuses reference images before anything is sent, instead of ignoring them', async () => {
    const agentRoot = scratchRoot();
    const work = scratchRoot();
    const file = writeReference(work, 'cat.png', pngBytes());
    writeImageSettings(agentRoot, { provider: 'google' });
    const registry = readyProvider('google');
    const { tool, seen } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'put a hat on it', referencedImagePaths: [file] }, { ctx: storyCtx(registry) });
    assert.equal(result.isError, true);
    assertSameText(textOf(result), REFERENCES_UNSUPPORTED);
    assert.equal(seen.request, 0);
    assert.deepEqual(registry.calls.generateImages, []);
    assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    assert.equal(storedBlock(agentRoot).provider, 'google', 'the selection is untouched: no route is swapped');
  });

  test('the openai wire posts the references as multipart images to /images/edits', async () => {
    const agentRoot = scratchRoot();
    const work = scratchRoot();
    const file = writeReference(work, 'cat.png', pngBytes());
    writeImageSettings(agentRoot, { provider: 'openai' });
    const sent = [];
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async (url, init) => {
        sent.push({ url, init });
        return jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] });
      },
    });
    const result = await run(tool, { prompt: 'put a hat on it', referencedImagePaths: [file] }, { ctx: storyCtx(readyProvider('openai')) });
    assert.notEqual(result.isError, true, textOf(result));
    assert.match(sent[0].url, /\/images\/edits$/);
    assert.ok(sent[0].init.body instanceof FormData);
    assert.equal(sent[0].init.body.get('prompt'), 'put a hat on it');
    assert.equal(sent[0].init.body.get('image').type, 'image/png');
  });

  test('an openrouter model without image input refuses the references with the roster sentence', async () => {
    const agentRoot = scratchRoot();
    const work = scratchRoot();
    const file = writeReference(work, 'cat.png', pngBytes());
    writeImageSettings(agentRoot, { provider: 'openrouter' });
    const registry = readyProvider('openrouter', {
      models: [{ provider: 'openrouter', id: 'someone/image', name: 'Image', type: 'image', input: ['text'] }],
    });
    const { tool, seen } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'put a hat on it', referencedImagePaths: [file] }, { ctx: storyCtx(registry) });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /accepts text prompts only; it cannot honour image references/);
    assert.equal(seen.request, 0);
    assert.deepEqual(registry.calls.generateImages, []);
  });

  test('the openai wire receives both options, and the saved file is the format the bytes are', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai' });
    const sent = [];
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async (url, init) => {
        sent.push({ url, init });
        return jsonAnswer(200, { data: [{ b64_json: webpBytes().toString('base64') }] });
      },
    });
    const registry = readyProvider('openai');
    const result = await run(tool, { prompt: 'a red fox', background: 'transparent', outputFormat: 'webp' }, { ctx: storyCtx(registry) });
    assert.notEqual(result.isError, true, textOf(result));
    const body = JSON.parse(sent[0].init.body);
    assert.equal(body.output_format, 'webp', 'the format goes on the wire as the wire spells it');
    assert.equal(body.background, 'transparent', 'and so does the background');
    assert.equal(result.details.outputFormat, 'webp');
    assert.equal(result.details.mimeType, 'image/webp');
    assert.match(result.details.path, /\.webp$/);
    assert.equal(result.details.alpha, 'present');
    assert.ok(textOf(result).includes('image/webp'), 'the answer names the real MIME');
  });

  test('bytes that are not the format the call asked for are refused, never relabelled', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openai' });
    const { tool } = makeTool({
      agentRoot,
      fetchImpl: async () => jsonAnswer(200, { data: [{ b64_json: pngBytes().toString('base64') }] }),
    });
    const result = await run(tool, { prompt: 'a red fox', outputFormat: 'webp' }, { ctx: storyCtx(readyProvider('openai')) });
    assert.equal(result.isError, true);
    assertTextMatches(textOf(result), /^image generation could not confirm an image: the bytes are not a WebP this tool accepts/);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the placeholder is removed');
  });

  test('a route that cannot choose its format saves what really came back, with the real extension', async () => {
    const agentRoot = scratchRoot();
    writeImageSettings(agentRoot, { provider: 'openrouter' });
    const registry = readyProvider('openrouter', {
      models: [{ provider: 'openrouter', id: 'someone/image', name: 'Image', type: 'image', input: ['text'] }],
      generated: [{ type: 'image', data: jpegBytes().toString('base64'), mimeType: 'image/jpeg' }],
    });
    const { tool } = makeTool({ agentRoot });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: storyCtx(registry) });
    assert.notEqual(result.isError, true, textOf(result));
    assert.match(result.details.path, /\.jpg$/, 'a jpeg is saved with the jpeg extension, not a png name');
    assert.equal(result.details.mimeType, 'image/jpeg');
    assert.equal(result.details.outputFormat, 'jpeg', 'and the answer reports the format it really got');
    assert.equal(result.details.alpha, 'absent', 'a jpeg never carries alpha');
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [path.basename(result.details.path)], 'one file, under one name');
  });

  test('a value the two options do not accept is refused before anything is sent, and never echoed', async () => {
    const cases: any[] = [
      [{ background: 'blurry' }, 'blurry', 'image_generate takes `background` as transparent, opaque or auto. Nothing was sent.'],
      [{ outputFormat: 'gif' }, 'gif', 'image_generate takes `outputFormat` as png, jpeg or webp. Nothing was sent.'],
      [{ background: 7 }, '7', 'image_generate takes `background` as transparent, opaque or auto. Nothing was sent.'],
    ];
    for (const [extra, echoed, expected] of cases) {
      const agentRoot = scratchRoot();
      const { tool, seen } = makeTool({ agentRoot });
      const result = await run(tool, { prompt: 'a red fox', ...extra });
      assert.equal(result.isError, true, Object.keys(extra).join(','));
      assertSameText(textOf(result), expected);
      assert.equal(textOf(result).includes(echoed), false, 'the refused value is never echoed');
      assert.equal(seen.auth, 0);
      assert.equal(seen.request, 0);
      assert.deepEqual(createdIn(generatedRoot(agentRoot)), []);
    }
  });
});
