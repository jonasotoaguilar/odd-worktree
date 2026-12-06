'use strict';
// T15 (S13 — video-generation): the model-facing `video_assets` tool, exercised through the boundary a
// caller sees — the tool the host receives, its declared schema, `execute` and the result it answers.
//
// Contract under test:
// - `createVideoAssetsTool(deps)` builds the tool and `registerVideoAssetsTool(pi, deps)` hands it to
//   the host; a host with no `registerTool` gets nothing and no throw.
// - The schema declares the ten operations of S13 and NOTHING that could choose a provider, an engine
//   or an option: the effective option of each section is configuration, and a caller that passes one
//   is refused rather than ignored.
// - `preflight` answers `{ok, sections:[{section, option, state, remedy}]}`, is never an error, reads
//   state only, reports the asked sections in catalog order and lets the first ready option of an
//   unconfigured section become the global default through the injected `writeDefault`.
// - Every operation except `preflight`, `status` and `artifact_read` checks its OWN section first and
//   refuses with that section's preflight remedy VERBATIM, before a handler, a runner, a fetch or a
//   file is touched.
// - The music section's two options are each the only one its operations run on, and the mismatch is
//   one fixed sentence naming the section, the configured option and `/video-generation`.
// - `artifact_write` takes the four hand-written artifacts and refuses `assets` and `render`, which
//   only tools write; a slug outside the one-segment rule is refused before a path exists.
// - A recorded retrieval materializes the cached bytes into the workspace `assets/` directory under a
//   stable `<kind>-<NN><ext>` name and merges its entry into `assets.json`, keeping what an earlier
//   recording put there; the entry a caller sees carries no cache path.
// - `status` lists the valid slugs of the workspace root, bounded, or resumes one production.
// - No credential ever appears in a result.
//
// Every dependency is injected and every directory is a scratch OS temp directory outside the
// worktree; nothing here reaches the network, a provider, a child process or a real credential.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOL = require('../lib/video-generation/assets-tool.js');
const { createCache } = require('../lib/video-generation/cache.js');

const KEY = 'synthetic-pexels-key-not-a-real-credential';
const FREESOUND_KEY = 'synthetic-freesound-key-not-a-real-credential';

const OPERATIONS = Object.freeze([
  'preflight',
  'status',
  'artifact_write',
  'artifact_read',
  'stock_search',
  'stock_fetch',
  'narrate',
  'music_search',
  'music_fetch',
  'music_synthesize',
]);

// Every parameter the tool declares, and nothing else: no provider, no engine, no option.
const PROPERTIES = Object.freeze([
  'operation',
  'sections',
  'slug',
  'name',
  'content',
  'replace',
  'kind',
  'query',
  'orientation',
  'limit',
  'candidate',
  'voice',
  'sample',
  'minDuration',
  'maxDuration',
  'cuts',
  'duration',
  'mood',
  'tempo',
  'seed',
]);

// The three refusal sentences this module owns, verbatim.
const NO_PROVIDER_PARAMETER = "video_assets takes only its declared parameters: there is no provider, engine or option parameter, because each section's option is set with /video-generation.";
const TOOL_WRITTEN_ARTIFACT = 'The assets and render artifacts are written by tools, so artifact_write does not take them.';

const OK = Object.freeze({ status: 0, stdout: '1.5\n', stderr: '', error: null });

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-assets-')));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  while (scratch.length > 0) {
    const dir = scratch.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory the OS refuses to remove is the OS's own to clean.
    }
  }
});

const textOf = (result) => result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');

/**
 * The tool with every seam injected, and a record of what those seams observed. `probes` maps an
 * option id to the state its readiness probe answers; every option not named is `ready`.
 */
function makeTool(overrides = {}) {
  const root = overrides.root ?? scratchDir();
  const workspaceRoot = path.join(root, 'video');
  const cacheRoot = path.join(root, 'cache');
  const cache = overrides.cache ?? createCache({ root: cacheRoot });
  const probes = overrides.probes ?? {};
  const seen = {
    handlers: { stockSearch: 0, stockFetch: 0, narrate: 0, musicSearch: 0, musicFetch: 0, musicSynthesize: 0 },
    calls: [],
    writeDefault: [],
    runs: [],
    fetches: [],
  };
  const readinessState = (optionId) => (typeof probes[optionId] === 'string' ? probes[optionId] : 'ready');
  const handler = (name, answer) => async (options) => {
    seen.handlers[name] += 1;
    seen.calls.push({ name, options });
    return answer(options);
  };
  const stockEntry = (options) => {
    const candidate = options.candidate !== null && typeof options.candidate === 'object' ? options.candidate : {};
    const bytes = Buffer.from(`synthetic media bytes for ${String(candidate.id ?? 'none')}`, 'utf8');
    const source = typeof candidate.downloadUrl === 'string'
      ? candidate.downloadUrl
      : 'https://videos.pexels.com/video-files/1/clip.mp4';
    const licence = 'Pexels License';
    const digest = cache.put({ bytes, source, licence });
    return {
      digest,
      path: cache.resolve(digest),
      kind: typeof candidate.kind === 'string' ? candidate.kind : 'video',
      source,
      licence,
      licenceUrl: 'https://www.pexels.com/license/',
      author: 'a person',
      width: 1920,
      height: 1080,
      duration: 4,
    };
  };
  const musicEntry = () => {
    const source = 'https://cdn.freesound.org/previews/1/1_1-hq.mp3';
    const licence = 'CC0';
    const digest = cache.put({ bytes: Buffer.from('ID3 synthetic preview bytes', 'latin1'), source, licence });
    return {
      digest,
      path: cache.resolve(digest),
      kind: 'audio',
      source,
      licence,
      licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      author: 'a person',
      attribution: null,
      duration: 12,
    };
  };
  const synthesized = (options) => {
    const digest = cache.put({ bytes: Buffer.from('RIFF synthetic bed bytes', 'latin1'), source: 'synth', licence: 'generated locally' });
    return {
      digest,
      path: cache.resolve(digest),
      kind: 'audio',
      source: 'synth',
      licence: 'generated locally',
      duration: options.duration,
    };
  };
  const deps = {
    env: {},
    roots: { workspaceRoot, cacheRoot, installRoot: path.join(root, 'models') },
    cache,
    settings: overrides.settings ?? {},
    readiness: { probe: overrides.readinessProbe ?? readinessState },
    getKey: overrides.getKey ?? (async () => KEY),
    fetch: async (url) => {
      seen.fetches.push(String(url));
      return null;
    },
    run: async (bin, argv) => {
      seen.runs.push({ bin, argv });
      return OK;
    },
    resolveBin: overrides.resolveBin ?? (() => null),
    probe: overrides.probe ?? (async () => 1.5),
    writeDefault: async (entry) => {
      seen.writeDefault.push(entry);
    },
    stockSearch: handler('stockSearch', () => overrides.candidates ?? []),
    stockFetch: handler('stockFetch', overrides.stockEntry ?? stockEntry),
    narrate: handler('narrate', () => (typeof overrides.narration === 'function'
      ? overrides.narration(cache)
      : overrides.narration ?? { provider: 'piper', voice: 'narrator', sample: false, sections: [] })),
    musicSearch: handler('musicSearch', () => ({ candidates: overrides.musicCandidates ?? [] })),
    musicFetch: handler('musicFetch', overrides.musicEntry ?? musicEntry),
    musicSynthesize: handler('musicSynthesize', overrides.synthEntry ?? synthesized),
  };
  const tool = TOOL.createVideoAssetsTool(deps);
  return { tool, deps, seen, root, workspaceRoot, cacheRoot, cache };
}

const call = (tool, params) => tool.execute('call-1', params, undefined, undefined, { cwd: process.cwd() });

describe('the video_assets surface', () => {
  test('registers video_assets on the host and declares no provider, engine or option parameter', () => {
    const registered = [];
    assert.equal(TOOL.registerVideoAssetsTool({ registerTool: (tool) => registered.push(tool) }, {}), true);
    assert.equal(registered.length, 1);
    const tool = registered[0];
    assert.equal(tool.name, 'video_assets');
    assert.equal(typeof tool.label, 'string');
    assert.equal(typeof tool.description, 'string');
    const schema = tool.parameters;
    assert.deepEqual(Object.keys(schema.properties).sort(), [...PROPERTIES].sort());
    assert.deepEqual(schema.required, ['operation']);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.properties.operation.enum, [...OPERATIONS]);
    for (const forbidden of ['provider', 'engine', 'option']) {
      assert.ok(!(forbidden in schema.properties), `the schema must not declare ${forbidden}`);
    }
  });

  test('a host without registerTool registers nothing and does not throw', () => {
    assert.equal(TOOL.registerVideoAssetsTool({}, {}), false);
    assert.equal(TOOL.registerVideoAssetsTool(null, {}), false);
  });

  test('refuses a provider parameter instead of ignoring it', async () => {
    const { tool, seen } = makeTool({ settings: { video: 'pexels' } });
    const result = await call(tool, { operation: 'stock_search', slug: 'demo', kind: 'video', query: 'sea', provider: 'pixabay' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), NO_PROVIDER_PARAMETER);
    assert.equal(seen.handlers.stockSearch, 0);
  });

  test('refuses an operation it does not have', async () => {
    const { tool } = makeTool();
    const result = await call(tool, { operation: 'render' });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^video_assets takes `operation` as one of /);
  });
});

describe('preflight', () => {
  test('reports every asked section with its option, its state and the remedy', async () => {
    const { tool } = makeTool({
      settings: { video: 'pexels', tts: 'azure', music: 'synth', engine: 'ffmpeg' },
      probes: { azure: 'no key' },
    });
    const result = await call(tool, { operation: 'preflight' });
    // A report that says "not ok" is information, not a failure of the call.
    assert.equal(result.isError, undefined);
    assert.equal(result.details.ok, false);
    const ttsRemedy = 'The tts section is set to azure, which is not ready; configure it with /video-generation.';
    assert.deepEqual(result.details.sections, [
      { section: 'video', option: 'pexels', state: 'ready', remedy: null },
      { section: 'tts', option: 'azure', state: 'no key', remedy: ttsRemedy },
      { section: 'music', option: 'synth', state: 'ready', remedy: null },
      { section: 'engine', option: 'ffmpeg', state: 'ready', remedy: null },
    ]);
    assert.ok(textOf(result).includes(ttsRemedy), 'the remedy is in the text the model reads');
  });

  test('answers ok for the asked sections only, and reads state without running or fetching', async () => {
    const { tool, seen } = makeTool({ settings: { video: 'pexels', tts: 'piper', music: 'freesound', engine: 'ffmpeg' } });
    const result = await call(tool, { operation: 'preflight', sections: ['tts'] });
    assert.equal(result.isError, undefined);
    assert.equal(result.details.ok, true);
    assert.deepEqual(result.details.sections.map((entry) => entry.section), ['tts']);
    assert.equal(seen.runs.length, 0);
    assert.equal(seen.fetches.length, 0);
    assert.deepEqual(seen.writeDefault, [], 'a stored choice is never written again');
  });

  test('an unconfigured section takes the first ready option and writes it as the global default', async () => {
    const { tool, seen } = makeTool({
      settings: {},
      probes: { pexels: 'no key', pixabay: 'ready' },
    });
    const result = await call(tool, { operation: 'preflight', sections: ['video'] });
    assert.equal(result.details.ok, true);
    assert.deepEqual(result.details.sections, [{ section: 'video', option: 'pixabay', state: 'ready', remedy: null }]);
    assert.deepEqual(seen.writeDefault, [{ document: 'global', key: 'video', value: 'pixabay' }]);
  });

  test('a section with nothing ready is unconfigured, and nothing is written', async () => {
    const { tool, seen } = makeTool({ settings: {}, probes: { pexels: 'no key', pixabay: 'no key' } });
    const result = await call(tool, { operation: 'preflight', sections: ['video'] });
    assert.equal(result.isError, undefined);
    assert.equal(result.details.ok, false);
    assert.deepEqual(result.details.sections, [
      {
        section: 'video',
        option: null,
        state: 'unconfigured',
        remedy: 'The video section has no ready option; configure one with /video-generation.',
      },
    ]);
    assert.deepEqual(seen.writeDefault, []);
  });
});

// Every operation that does work checks its own section first. `params` is a complete request for
// that operation, so the only reason it can be refused is the section.
const GATED = Object.freeze([
  {
    operation: 'stock_search',
    section: 'video',
    option: 'pexels',
    state: 'no key',
    params: { slug: 'demo', kind: 'video', query: 'sea' },
  },
  {
    operation: 'stock_fetch',
    section: 'video',
    option: 'pexels',
    state: 'no key',
    params: {
      slug: 'demo',
      candidate: { provider: 'pexels', kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/1/clip.mp4' },
    },
  },
  {
    operation: 'narrate',
    section: 'tts',
    option: 'piper',
    state: 'not installed',
    params: { slug: 'demo', voice: 'narrator', sections: [{ id: 's1', text: 'hello' }] },
  },
  {
    operation: 'music_search',
    section: 'music',
    option: 'freesound',
    state: 'no key',
    params: { slug: 'demo', query: 'calm' },
  },
  {
    operation: 'music_fetch',
    section: 'music',
    option: 'freesound',
    state: 'no key',
    params: { slug: 'demo', candidate: { id: 1 } },
  },
  {
    operation: 'music_synthesize',
    section: 'music',
    option: 'freesound',
    state: 'no key',
    params: { slug: 'demo', cuts: [0], duration: 2, mood: 'calm' },
  },
]);

describe('the early refusal', () => {
  test('every operation that needs a section refuses with its remedy verbatim and does nothing else', async () => {
    for (const gate of GATED) {
      const { tool, seen, workspaceRoot } = makeTool({
        settings: { [gate.section]: gate.option },
        probes: { [gate.option]: gate.state },
      });
      const result = await call(tool, { operation: gate.operation, ...gate.params });
      const remedy = `The ${gate.section} section is set to ${gate.option}, which is not ready; configure it with /video-generation.`;
      assert.equal(result.isError, true, gate.operation);
      assert.equal(textOf(result), remedy, gate.operation);
      assert.deepEqual(
        seen.handlers,
        { stockSearch: 0, stockFetch: 0, narrate: 0, musicSearch: 0, musicFetch: 0, musicSynthesize: 0 },
        gate.operation,
      );
      assert.equal(seen.runs.length, 0, gate.operation);
      assert.equal(seen.fetches.length, 0, gate.operation);
      assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo')), false, gate.operation);
    }
  });

  test('status and artifact_read check no section at all', async () => {
    const { tool, seen } = makeTool({
      settings: { video: 'pexels', tts: 'piper', music: 'freesound', engine: 'ffmpeg' },
    });
    const missing = await call(tool, { operation: 'artifact_read', slug: 'demo', name: 'plan' });
    assert.equal(missing.isError, true);
    assert.equal(textOf(missing), 'The plan artifact has not been written yet.');
    const listed = await call(tool, { operation: 'status' });
    assert.equal(listed.isError, undefined);
    assert.deepEqual(seen.handlers, {
      stockSearch: 0,
      stockFetch: 0,
      narrate: 0,
      musicSearch: 0,
      musicFetch: 0,
      musicSynthesize: 0,
    });
  });
});

describe('the music section option', () => {
  test('the search and the fetch need freesound, and say so in one sentence', async () => {
    for (const operation of ['music_search', 'music_fetch']) {
      const { tool, seen } = makeTool({ settings: { music: 'synth' } });
      const params = operation === 'music_search'
        ? { operation, slug: 'demo', query: 'calm' }
        : { operation, slug: 'demo', candidate: { id: 1 } };
      const result = await call(tool, params);
      assert.equal(result.isError, true, operation);
      assert.equal(textOf(result), 'The music section is set to synth, and this operation needs freesound: choose freesound with /video-generation.', operation);
      assert.equal(seen.handlers[operation === 'music_search' ? 'musicSearch' : 'musicFetch'], 0, operation);
    }
  });

  test('the synthesizer needs synth, and says so in one sentence', async () => {
    const { tool, seen } = makeTool({ settings: { music: 'freesound' } });
    const result = await call(tool, { operation: 'music_synthesize', slug: 'demo', cuts: [0], duration: 2, mood: 'calm' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'The music section is set to freesound, and this operation needs synth: choose synth with /video-generation.');
    assert.equal(seen.handlers.musicSynthesize, 0);
  });
});

describe('artifacts', () => {
  const PLAN = { title: 'Harbour at dawn', platform: 'youtube', target_duration: 30 };

  test('writes one artifact and reads it back', async () => {
    const { tool, workspaceRoot } = makeTool();
    const written = await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'plan', content: PLAN });
    assert.equal(written.isError, undefined);
    assert.equal(written.details.name, 'plan');
    assert.equal(written.details.file, path.join(workspaceRoot, 'demo', 'plan.json'));
    assert.ok(fs.existsSync(written.details.file));
    const read = await call(tool, { operation: 'artifact_read', slug: 'demo', name: 'plan' });
    assert.equal(read.isError, undefined);
    assert.deepEqual(read.details.content, PLAN);
    assert.ok(textOf(read).includes('"title": "Harbour at dawn"'));
  });

  test('checks no section before writing', async () => {
    const { tool, seen, workspaceRoot } = makeTool({ settings: {}, probes: { pexels: 'no key', pixabay: 'no key' } });
    const written = await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'plan', content: PLAN });
    assert.equal(written.isError, undefined);
    assert.ok(fs.existsSync(path.join(workspaceRoot, 'demo', 'plan.json')));
    assert.deepEqual(seen.writeDefault, []);
  });

  test('refuses the assets and render names, which only tools write', async () => {
    const { tool, workspaceRoot } = makeTool();
    for (const name of ['assets', 'render']) {
      const result = await call(tool, { operation: 'artifact_write', slug: 'demo', name, content: { assets: [] } });
      assert.equal(result.isError, true, name);
      assert.equal(textOf(result), TOOL_WRITTEN_ARTIFACT, name);
      assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo')), false, name);
    }
    const unknown = await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'mood', content: {} });
    assert.equal(unknown.isError, true);
    assert.match(textOf(unknown), /^video_assets writes the plan, script, scene_plan and timeline artifacts/);
  });

  test('refuses a slug that is not one path segment, before a path exists', async () => {
    const { tool, workspaceRoot } = makeTool();
    for (const slug of ['Demo', '../escape', 'de mo', '']) {
      const result = await call(tool, { operation: 'artifact_write', slug, name: 'plan', content: PLAN });
      assert.equal(result.isError, true, slug);
      assert.equal(textOf(result), 'The video slug must be one path segment of lowercase letters, digits, dashes and dots.', slug);
    }
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'Demo')), false);
    assert.equal(fs.existsSync(path.join(path.dirname(workspaceRoot), 'escape')), false);
  });

  test('refuses to overwrite without the flag and replaces with it', async () => {
    const { tool } = makeTool();
    await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'plan', content: PLAN });
    const refused = await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'plan', content: { ...PLAN, title: 'Other' } });
    assert.equal(refused.isError, true);
    assert.equal(textOf(refused), 'That artifact already exists; it is replaced only when the caller asks for it.');
    const replaced = await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'plan', content: { ...PLAN, title: 'Other' }, replace: true });
    assert.equal(replaced.isError, undefined);
    const read = await call(tool, { operation: 'artifact_read', slug: 'demo', name: 'plan' });
    assert.equal(read.details.content.title, 'Other');
  });
});

describe('recording a retrieved asset', () => {
  const manifestOf = (workspaceRoot, slug = 'demo') => JSON.parse(fs.readFileSync(path.join(workspaceRoot, slug, 'assets.json'), 'utf8'));

  test('stock_fetch materializes the clip into assets/ and lists it in assets.json', async () => {
    const { tool, seen, workspaceRoot, cacheRoot } = makeTool({ settings: { video: 'pexels' } });
    const candidate = {
      provider: 'pexels',
      id: 41,
      kind: 'video',
      downloadUrl: 'https://videos.pexels.com/video-files/41/clip.mp4',
      width: 1920,
      height: 1080,
      duration: 4,
      licence: 'Pexels License',
    };
    const result = await call(tool, { operation: 'stock_fetch', slug: 'demo', candidate });
    assert.equal(result.isError, undefined);
    assert.equal(seen.handlers.stockFetch, 1);
    assert.equal(seen.calls[0].options.provider, 'pexels');
    const asset = result.details.assets[0];
    assert.equal(asset.file, path.join(workspaceRoot, 'demo', 'assets', 'video-01.mp4'));
    assert.ok(fs.existsSync(asset.file));
    assert.deepEqual(Object.keys(asset).sort(), ['digest', 'duration', 'file', 'height', 'id', 'licence', 'width'].sort());
    const manifest = manifestOf(workspaceRoot);
    assert.equal(manifest.assets.length, 1);
    assert.equal(manifest.assets[0].file, path.join(workspaceRoot, 'demo', 'assets', 'video-01.mp4'));
    assert.equal(manifest.assets[0].source, candidate.downloadUrl);
    assert.equal(manifest.assets[0].licence, 'Pexels License');
    assert.equal(manifest.assets[0].path, undefined, 'the cache path is never recorded');
    assert.equal(JSON.stringify(result).includes(cacheRoot), false, 'no absolute cache path in the answer');
    assert.equal(JSON.stringify(manifest).includes(cacheRoot), false, 'no absolute cache path in the manifest');
  });

  test('a second recording keeps the first entry and adds its own name', async () => {
    const { tool, workspaceRoot } = makeTool({ settings: { video: 'pexels' } });
    await call(tool, {
      operation: 'stock_fetch',
      slug: 'demo',
      candidate: { provider: 'pexels', id: 1, kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/1/a.mp4' },
    });
    const second = await call(tool, {
      operation: 'stock_fetch',
      slug: 'demo',
      candidate: { provider: 'pexels', id: 2, kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/2/b.mp4' },
    });
    assert.equal(second.details.assets[0].file, path.join(workspaceRoot, 'demo', 'assets', 'video-02.mp4'));
    const manifest = manifestOf(workspaceRoot);
    assert.equal(manifest.assets.length, 2);
    assert.equal(manifest.assets[0].file, path.join(workspaceRoot, 'demo', 'assets', 'video-01.mp4'));
    assert.equal(manifest.assets[1].file, path.join(workspaceRoot, 'demo', 'assets', 'video-02.mp4'));
    assert.ok(fs.existsSync(manifest.assets[0].file));
    assert.ok(fs.existsSync(manifest.assets[1].file));
  });

  test('an image keeps the extension of its own URL', async () => {
    const { tool, workspaceRoot } = makeTool({ settings: { video: 'pexels' } });
    const result = await call(tool, {
      operation: 'stock_fetch',
      slug: 'demo',
      candidate: { provider: 'pexels', id: 7, kind: 'image', downloadUrl: 'https://images.pexels.com/photos/7/seven.png' },
    });
    assert.equal(result.details.assets[0].file, path.join(workspaceRoot, 'demo', 'assets', 'image-01.png'));
  });

  test('narrate records one audio file per section, .wav when the bytes say RIFF and .mp3 otherwise', async () => {
    const narration = (cache) => {
      const wavDigest = cache.put({ bytes: Buffer.from('RIFF....WAVEfmt synthetic', 'latin1'), source: 'tts:piper', licence: 'the installed piper voice licence' });
      const mp3Digest = cache.put({ bytes: Buffer.from('ID3 synthetic narration bytes', 'latin1'), source: 'tts:elevenlabs', licence: 'ElevenLabs terms of service' });
      return {
        provider: 'piper',
        voice: 'narrator',
        sample: false,
        sections: [
          { id: 's1', digest: wavDigest, path: cache.resolve(wavDigest), kind: 'audio', source: 'tts:piper', voice: 'narrator', duration: 3.2, licence: 'the installed piper voice licence' },
          { id: 's2', digest: mp3Digest, path: cache.resolve(mp3Digest), kind: 'audio', source: 'tts:elevenlabs', voice: 'narrator', duration: 4.1, licence: 'ElevenLabs terms of service' },
        ],
      };
    };
    const { tool, workspaceRoot, cacheRoot, seen } = makeTool({ settings: { tts: 'piper' }, narration });
    const result = await call(tool, { operation: 'narrate', slug: 'demo', voice: 'narrator', sections: [{ id: 's1', text: 'hello' }] });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(seen.calls[0].options.probe !== undefined, true, 'the duration probe reaches the narration handler');
    assert.equal(result.details.assets.length, 2);
    const assets = path.join(workspaceRoot, 'demo', 'assets');
    assert.equal(result.details.assets[0].file, path.join(assets, 'audio-01.wav'));
    assert.equal(result.details.assets[1].file, path.join(assets, 'audio-02.mp3'));
    assert.deepEqual(result.details.assets.map((entry) => entry.id), ['s1', 's2']);
    assert.equal(JSON.stringify(result).includes(cacheRoot), false, 'no cache path in the answer');
  });

  test('music_fetch and music_synthesize record the track and the synthesized bed', async () => {
    const { tool, workspaceRoot } = makeTool({ settings: { music: 'freesound' } });
    const fetched = await call(tool, {
      operation: 'music_fetch',
      slug: 'demo',
      candidate: { id: 1, duration: 12, previewUrl: 'https://cdn.freesound.org/previews/1/1_1-hq.mp3', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    });
    assert.equal(fetched.isError, undefined);
    assert.equal(fetched.details.assets[0].file, path.join(workspaceRoot, 'demo', 'assets', 'audio-01.mp3'));

    const { tool: synthesizer, workspaceRoot: synthRoot } = makeTool({ settings: { music: 'synth' } });
    const synthesized = await call(synthesizer, { operation: 'music_synthesize', slug: 'demo', cuts: [0, 2], duration: 4, mood: 'calm' });
    assert.equal(synthesized.isError, undefined);
    assert.equal(synthesized.details.assets[0].file, path.join(synthRoot, 'demo', 'assets', 'audio-01.wav'));
    assert.equal(synthesized.details.assets[0].duration, 4);
  });
});

describe('the default wiring', () => {
  test('the project keeps the artifacts and the agent dir keeps the cache', async () => {
    const root = scratchDir();
    const cwd = path.join(root, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    const agentDir = path.join(root, 'agent');
    const seen = { cache: null };
    const tool = TOOL.createVideoAssetsTool({
      env: { PI_CODING_AGENT_DIR: agentDir },
      // Pi's own merged settings view, which is what the shipped reading asks for first.
      pi: { getSettings: () => ({ videoGeneration: { video: 'pixabay' } }) },
      readiness: { probe: () => 'ready' },
      run: async () => OK,
      stockFetch: async ({ cache }) => {
        seen.cache = cache;
        const digest = cache.put({ bytes: Buffer.from('synthetic clip', 'utf8'), source: 'https://cdn.pixabay.com/video/1.mp4', licence: 'Pixabay Content License' });
        return {
          digest,
          path: cache.resolve(digest),
          kind: 'video',
          source: 'https://cdn.pixabay.com/video/1.mp4',
          licence: 'Pixabay Content License',
        };
      },
    });
    const ctx = { cwd };

    const written = await tool.execute('call-1', { operation: 'artifact_write', slug: 'demo', name: 'plan', content: { title: 'T', platform: 'youtube', target_duration: 10 } }, undefined, undefined, ctx);
    assert.equal(written.details.file, path.join(cwd, '.pi', 'video', 'demo', 'plan.json'));

    const report = await tool.execute('call-1', { operation: 'preflight', sections: ['video'] }, undefined, undefined, ctx);
    assert.deepEqual(report.details.sections, [{ section: 'video', option: 'pixabay', state: 'ready', remedy: null }]);

    const fetched = await tool.execute('call-1', { operation: 'stock_fetch', slug: 'demo', candidate: { provider: 'pixabay', kind: 'video', downloadUrl: 'https://cdn.pixabay.com/video/1.mp4' } }, undefined, undefined, ctx);
    assert.equal(fetched.isError, undefined, textOf(fetched));
    assert.equal(fetched.details.assets[0].file, path.join(cwd, '.pi', 'video', 'demo', 'assets', 'video-01.mp4'));
    assert.deepEqual(seen.cache.root, path.join(agentDir, 'video', 'cache'));
  });
});

describe('status', () => {
  test('lists the valid slugs of the workspace root and nothing else', async () => {
    const { tool, workspaceRoot } = makeTool();
    fs.mkdirSync(path.join(workspaceRoot, 'alpha'), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, 'beta'), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, 'Not A Slug'), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'notes.txt'), 'x');
    const result = await call(tool, { operation: 'status' });
    assert.equal(result.isError, undefined);
    assert.deepEqual(result.details.slugs, ['alpha', 'beta']);
    assert.ok(textOf(result).includes('- alpha'));
  });

  test('bounds the listing at 100 productions', async () => {
    const { tool, workspaceRoot } = makeTool();
    for (let index = 0; index < 101; index += 1) {
      fs.mkdirSync(path.join(workspaceRoot, `slug-${String(index).padStart(3, '0')}`), { recursive: true });
    }
    const result = await call(tool, { operation: 'status' });
    assert.equal(result.details.slugs.length, 100);
    assert.equal(result.details.total, 101);
    assert.ok(textOf(result).includes('…and 1 more'));
  });

  test('resumes one production', async () => {
    const { tool } = makeTool();
    await call(tool, { operation: 'artifact_write', slug: 'demo', name: 'plan', content: { title: 'T', platform: 'youtube', target_duration: 10 } });
    const result = await call(tool, { operation: 'status', slug: 'demo' });
    assert.equal(result.isError, undefined);
    assert.deepEqual(result.details.present, ['plan']);
    assert.equal(result.details.lastValid, 'plan');
    assert.equal(result.details.next, 'script');
    assert.equal(result.details.complete, false);
  });
});

describe('no credential reaches a result', () => {
  test('the key a handler resolves never appears in a result', async () => {
    const keyed = async (service) => (service === 'freesound' ? FREESOUND_KEY : KEY);
    const { tool } = makeTool({
      settings: { video: 'pexels', music: 'freesound' },
      getKey: keyed,
      candidates: [{ provider: 'pexels', id: 1, kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/1/a.mp4', licence: 'Pexels License' }],
      musicCandidates: [{ id: 2, title: 'calm', previewUrl: 'https://cdn.freesound.org/previews/2/2_2-hq.mp3', licence: 'CC0' }],
    });
    const results = [
      await call(tool, { operation: 'preflight' }),
      await call(tool, { operation: 'status' }),
      await call(tool, { operation: 'stock_search', slug: 'demo', kind: 'video', query: 'sea' }),
      await call(tool, { operation: 'stock_fetch', slug: 'demo', candidate: { provider: 'pexels', id: 1, kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/1/a.mp4' } }),
      await call(tool, { operation: 'music_search', slug: 'demo', query: 'calm' }),
      await call(tool, { operation: 'music_fetch', slug: 'demo', candidate: { id: 2, previewUrl: 'https://cdn.freesound.org/previews/2/2_2-hq.mp3' } }),
    ];
    for (const result of results) {
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(KEY), false);
      assert.equal(serialized.includes(FREESOUND_KEY), false);
    }
  });

  test('a search answers the candidates a caller can pass on, as objects', async () => {
    const candidate = { provider: 'pexels', id: 1, kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/1/a.mp4', licence: 'Pexels License' };
    const { tool, seen } = makeTool({ settings: { video: 'pexels' }, candidates: [candidate] });
    const result = await call(tool, { operation: 'stock_search', slug: 'demo', kind: 'video', query: 'sea', orientation: 'landscape', limit: 5 });
    assert.equal(result.isError, undefined);
    assert.deepEqual(result.details.candidates, [candidate]);
    assert.ok(textOf(result).includes(JSON.stringify(candidate)));
    const options = seen.calls[0].options;
    assert.equal(options.provider, 'pexels');
    assert.equal(options.kind, 'video');
    assert.equal(options.query, 'sea');
    assert.equal(options.orientation, 'landscape');
    assert.equal(options.limit, 5);
    assert.equal(typeof options.getKey, 'function');
    assert.equal(typeof options.fetch, 'function');
  });
});

describe('the narration cue vocabulary the schema announces', () => {
  test('the sections description names exactly the cue keys narrate() accepts, and none of the retired ones', () => {
    const { createVideoAssetsTool } = require('../lib/video-generation/assets-tool.js');
    const narration = require('../lib/video-generation/narration.js');
    const tool = createVideoAssetsTool({ ctx: { cwd: '/tmp', modelRegistry: {} }, env: { PI_CODING_AGENT_DIR: '/tmp/agent-x' } });
    const text = tool.parameters.properties.sections.description;
    for (const key of ['rate', 'intensity', 'stress_words', 'lead_in_seconds', 'tail_seconds', 'markup_text']) {
      assert.ok(text.includes(`\`${key}\``), `announces ${key}`);
    }
    for (const retired of ['pace', 'energy', 'emphasis_words', 'pause_before_seconds', 'pause_after_seconds', 'provider_text']) {
      assert.equal(text.includes(`\`${retired}\``), false, `no longer announces ${retired}`);
    }
    assert.equal(typeof narration.speedForRate, 'function');
  });
});

// --- narration follows the engine that answered ----------------------------------------------

// The tool that narrates through its OWN runner, so what narration would receive is observable: the
// injected `narrate` calls `options.run` exactly as `narration.js` does, with the literal bin `piper`
// and narration's fixed argv, and the test asserts what the wiring turned that into.
function narratingTool(engine) {
  const root = scratchDir();
  const workspaceRoot = path.join(root, 'video');
  const cacheRoot = path.join(root, 'cache');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const calls = [];
  const tool = TOOL.createVideoAssetsTool({
    env: {},
    roots: { workspaceRoot, cacheRoot, installRoot: path.join(root, 'models') },
    cache: createCache({ root: cacheRoot }),
    settings: { tts: 'piper' },
    readiness: { probe: () => 'ready' },
    probe: async () => 1,
    run: async (bin, argv, options) => {
      calls.push({ bin, argv, options });
      return OK;
    },
    ...engine,
    narrate: async (options) => {
      await options.run(
        'piper',
        ['--model', '/models/voices/v/v.onnx', '--output_file', '/tmp/out.wav'],
        { timeoutMs: 5, input: 'Hola.' },
      );
      return { provider: 'piper', voice: 'v', sample: false, sections: [] };
    },
  });
  return { tool, calls };
}

const narrateRequest = Object.freeze({
  operation: 'narrate',
  slug: 'demo',
  voice: 'v',
  sections: [{ id: 's1', text: 'Hola.' }],
});

describe('the narration runner follows the engine', () => {
  test('the Python engine is reached as `python3 -m piper_tts` before narration\'s fixed argv', async () => {
    const { tool, calls } = narratingTool({
      resolveEngine: async () => ({ kind: 'python', bin: 'python3', args: ['-m', 'piper_tts'] }),
    });

    const result = await call(tool, narrateRequest);

    assert.equal(result.isError, undefined, textOf(result));
    assert.deepEqual(calls, [{
      bin: 'python3',
      argv: ['-m', 'piper_tts', '--model', '/models/voices/v/v.onnx', '--output_file', '/tmp/out.wav'],
      options: { timeoutMs: 5, input: 'Hola.' },
    }]);
  });

  test('this package\'s install and `piper` on PATH run narration\'s argv unchanged', async () => {
    for (const engine of [
      { kind: 'installed', bin: '/models/piper/linux-x64/piper', args: [] },
      { kind: 'path', bin: 'piper', args: [] },
    ]) {
      const { tool, calls } = narratingTool({ resolveEngine: async () => engine });
      const result = await call(tool, narrateRequest);
      assert.equal(result.isError, undefined, textOf(result));
      assert.equal(calls[0].bin, engine.bin);
      assert.deepEqual(calls[0].argv, ['--model', '/models/voices/v/v.onnx', '--output_file', '/tmp/out.wav']);
    }
  });

  test('falls back to the literal `piper` when nothing resolves', async () => {
    const { tool, calls } = narratingTool({ resolveEngine: async () => null });

    const result = await call(tool, narrateRequest);

    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(calls[0].bin, 'piper');
    assert.deepEqual(calls[0].argv, ['--model', '/models/voices/v/v.onnx', '--output_file', '/tmp/out.wav']);
  });

  test('keeps the old `resolveBin` seam when a caller still hands over a bare path', async () => {
    const { tool, calls } = narratingTool({ resolveBin: () => '/old/piper' });

    const result = await call(tool, narrateRequest);

    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(calls[0].bin, '/old/piper');
    assert.deepEqual(calls[0].argv, ['--model', '/models/voices/v/v.onnx', '--output_file', '/tmp/out.wav']);
  });
});
