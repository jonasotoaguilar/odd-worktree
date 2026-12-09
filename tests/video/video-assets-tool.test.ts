'use strict';
// T15 (S13 — video-generation): the model-facing `video_assets` tool, exercised through the boundary a
// caller sees — the tool the host receives, its declared schema, `execute` and the result it answers.
//
// Contract under test:
// - `createVideoAssetsTool(deps)` builds the tool and `registerVideoAssetsTool(pi, deps)` hands it to
//   the host; a host with no `registerTool` gets nothing and no throw.
// - The schema declares the thirteen operations of S13 and NOTHING that could choose a provider, an engine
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
//   recording put there; the entry a caller sees carries no cache path. A synthesized bed records
//   the seed, the mood and the tempo the render consumed, prints them once and keeps them in the
//   manifest, so the bed can be asked for again from its own record.
// - `status` lists the valid slugs of the workspace root, bounded, or resumes one production.
// - `publish_package` checks no section, reads the render, the publish artifact and the timeline's
//   shape, and answers one folder per target with the render copied, the metadata and the text files
//   the publish artifact carries; it uploads nothing.
// - No credential ever appears in a result.
//
// Every dependency is injected and every directory is a scratch OS temp directory outside the
// worktree; nothing here reaches the network, a provider, a child process or a real credential.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOL = require('../../lib/video-generation/assets-tool.ts');
const MUSIC = require('../../lib/video-generation/music.ts');
const { createCache } = require('../../lib/video-generation/cache.ts');
const { validateArtifact } = require('../../lib/video-generation/artifacts.ts');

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
  'file_import',
  'video_generate',
  'publish_package',
]);

// Every parameter the tool declares, and nothing else: no provider, no engine, no option, no model.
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
  'path',
  'prompt',
  'seconds',
  'size',
  'from_asset',
  'confirm',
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

// The four local video models are options of the `video` section too: "nothing ready" needs them
// not installed, because the fake probe answers `ready` for any id it is not told about.
const NO_WAN = {
  'wan21-t2v-1.3b-q4': 'not installed',
  'wan22-ti2v-5b-q3': 'not installed',
  'wan22-ti2v-5b-q4': 'not installed',
  'wan22-ti2v-5b-q8': 'not installed',
};

/**
 * The tool with every seam injected, and a record of what those seams observed. `probes` maps an
 * option id to the state its readiness probe answers; every option not named is `ready`.
 */
function makeTool(overrides: any = {}) {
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
      cuts: options.cuts,
      mood: options.mood,
      tempo: options.tempo === undefined ? 120 : options.tempo,
      seed: options.seed === undefined ? 1 : options.seed,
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
    musicSynthesize: handler('musicSynthesize', overrides.musicSynthesize ?? overrides.synthEntry ?? synthesized),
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
    const { tool, seen } = makeTool({ settings: {}, probes: { pexels: 'no key', pixabay: 'no key', ...NO_WAN } });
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
  {
    operation: 'video_generate',
    section: 'video',
    option: 'wan22-ti2v-5b-q4',
    state: 'not installed',
    params: { slug: 'demo', prompt: 'a lantern over a river' },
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
    const { tool, seen, workspaceRoot } = makeTool({ settings: {}, probes: { pexels: 'no key', pixabay: 'no key', ...NO_WAN } });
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
    assert.match(textOf(unknown), /^video_assets writes the plan, script, scene_plan, timeline and publish artifacts/);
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

// The bed line a synthesized bed prints, and the facts of the answer that are not the bed's own.
const BED_LINE = /^ {2}seed (\d+) · mood (major|minor) · tempo ([0-9.]+) bpm$/;

const bedLines = (text) => text.split('\n').filter((line) => BED_LINE.test(line));

// Every line that is not a path or a digest: the words of the answer itself, where a repeated fact
// would show up.
const proseOf = (text) => text
  .split('\n')
  .filter((line) => !line.startsWith('  file:') && !line.startsWith('  digest:'))
  .join('\n');

describe('recording a retrieved asset', () => {
  const manifestOf = (workspaceRoot, slug = 'demo') => JSON.parse(fs.readFileSync(path.join(workspaceRoot, slug, 'assets.json'), 'utf8'));

  test('an asset line never leaves an empty fact between its separators', async () => {
    // `recordedText` lists what the answer knows about a file; a fact the public asset does not
    // carry must not become a hole in the line, which is how every recorded answer read once.
    const { tool } = makeTool({ settings: { video: 'pexels' } });
    const candidate = {
      provider: 'pexels',
      id: 42,
      kind: 'video',
      downloadUrl: 'https://videos.pexels.com/video-files/42/clip.mp4',
      width: 1920,
      height: 1080,
      duration: 4,
      licence: 'Pexels License',
    };
    const result = await call(tool, { operation: 'stock_fetch', slug: 'demo', candidate });
    assert.equal(result.isError, undefined);
    const line = textOf(result).split('\n').find((entry) => entry.startsWith('- '));
    assert.ok(line !== undefined, textOf(result));
    assert.equal(/·\s*·/.test(line), false, `no empty fact in the asset line: ${line}`);
    assert.ok(line.includes('Pexels License'), line);
    assert.ok(line.includes('4 s'), line);
  });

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
    assert.deepEqual(bedLines(textOf(result)), [], 'a downloaded clip prints no bed line');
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
    assert.deepEqual(bedLines(textOf(result)), [], 'a narrated section prints no bed line');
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
    assert.deepEqual(bedLines(textOf(fetched)), [], 'a fetched track prints no bed line');

    const { tool: synthesizer, workspaceRoot: synthRoot } = makeTool({ settings: { music: 'synth' } });
    const synthesized = await call(synthesizer, { operation: 'music_synthesize', slug: 'demo', cuts: [0, 2], duration: 4, mood: 'calm' });
    assert.equal(synthesized.isError, undefined);
    assert.equal(synthesized.details.assets[0].file, path.join(synthRoot, 'demo', 'assets', 'audio-01.wav'));
    assert.equal(synthesized.details.assets[0].duration, 4);
  });
});

// The bed `music_synthesize` writes is byte-identical for the same request, so the request has to be
// readable from its own record: the seed, the mood and the tempo the render CONSUMED are printed on
// one line and recorded beside the cuts and the duration `assets.json` already carried. The answer
// prints the duration already, so nothing here repeats it.
describe('the synthesized bed can be asked for again', () => {
  const manifestOf = (workspaceRoot, slug = 'demo') => JSON.parse(fs.readFileSync(path.join(workspaceRoot, slug, 'assets.json'), 'utf8'));
  const synthTool = () => makeTool({ settings: { music: 'synth' }, musicSynthesize: MUSIC.musicSynthesize });

  test('the answer prints the seed, the mood and the tempo once, and the record keeps them', async () => {
    const { tool, workspaceRoot } = synthTool();
    const result = await call(tool, { operation: 'music_synthesize', slug: 'demo', cuts: [0.5, 1.5], duration: 3, mood: 'minor' });
    assert.equal(result.isError, undefined, textOf(result));

    const prose = proseOf(textOf(result));
    for (const fact of ['seed', 'mood', 'tempo']) {
      assert.equal(prose.match(new RegExp(`\\b${fact}\\b`, 'g')).length, 1, `${fact} is printed exactly once`);
    }
    assert.deepEqual(bedLines(textOf(result)), ['  seed 1 · mood minor · tempo 120 bpm'], 'one line, the default seed and tempo included');

    const manifest = manifestOf(workspaceRoot);
    assert.doesNotThrow(() => validateArtifact('assets', manifest), 'the assets artifact still validates');
    assert.equal(manifest.assets.length, 1);
    const [record] = manifest.assets;
    assert.equal(record.seed, 1);
    assert.equal(record.mood, 'minor');
    assert.equal(record.tempo, 120);
    assert.deepEqual(record.cuts, [0.5, 1.5]);
    assert.equal(record.duration, 3);
  });

  test('asking again with what it printed and recorded gives the same digest', async () => {
    const { tool, workspaceRoot } = synthTool();
    const first = await call(tool, {
      operation: 'music_synthesize',
      slug: 'demo',
      cuts: [0.5, 1.5],
      duration: 3,
      mood: 'major',
      tempo: 96,
      seed: 7,
    });
    assert.equal(first.isError, undefined, textOf(first));
    const [bed] = bedLines(textOf(first));
    assert.ok(bed !== undefined, `expected one bed line, got:\n${textOf(first)}`);
    const [, printedSeed, printedMood, printedTempo] = BED_LINE.exec(bed);
    assert.deepEqual([Number(printedSeed), printedMood, Number(printedTempo)], [7, 'major', 96]);

    const recorded = manifestOf(workspaceRoot).assets[0];
    const request = {
      operation: 'music_synthesize',
      slug: 'demo',
      cuts: recorded.cuts,
      duration: recorded.duration,
      mood: printedMood,
      tempo: Number(printedTempo),
      seed: Number(printedSeed),
    };

    const again = await call(tool, request);
    assert.equal(again.isError, undefined, textOf(again));
    assert.equal(again.details.assets[0].digest, first.details.assets[0].digest);
    assert.equal(again.details.assets[0].file, first.details.assets[0].file);

    const other = await call(tool, { ...request, seed: Number(printedSeed) + 1 });
    assert.notEqual(other.details.assets[0].digest, first.details.assets[0].digest, 'the seed really decides the bytes');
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
    const { createVideoAssetsTool } = require('../../lib/video-generation/assets-tool.ts');
    const narration = require('../../lib/video-generation/narration.ts');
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
// injected `narrate` calls `options.run` exactly as `narration.ts` does, with the literal bin `piper`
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

// T22 (S12): the publication stage through the tool a host receives. It reads the two artifacts it
// needs plus the shape the timeline owns, writes one folder per target inside the production, and
// touches no provider, runner or network: a package is made of files the production already holds.
describe('publishing a package', () => {
  const SIDEWAYS = { 'wan21-t2v-1.3b-q4': 'not installed', 'wan22-ti2v-5b-q3': 'not installed', 'wan22-ti2v-5b-q4': 'not installed', 'wan22-ti2v-5b-q8': 'not installed' };
  const TIMELINE = { width: 1080, height: 1920, fps: 30, segments: [{ id: 'shot-1', kind: 'image', file: 'shot-01.png', duration: 9 }] };
  const PUBLISH = {
    targets: ['youtube-shorts', 'tiktok'],
    title: 'Harbour at dawn',
    description: 'The harbour before the boats leave.',
    tags: ['harbour'],
    thumbnail: 'the harbour wall at first light',
  };
  const VIDEO = Buffer.from('synthetic rendered picture', 'utf8');

  // The render.json a finished compose phase leaves, and the file it names. `render` is the one
  // artifact a tool writes, so it is written here rather than through `artifact_write`.
  function renderInto(workspaceRoot, slug) {
    const rendersDir = path.join(workspaceRoot, slug, 'renders');
    fs.mkdirSync(rendersDir, { recursive: true });
    const output = path.join(rendersDir, 'final.mp4');
    fs.writeFileSync(output, VIDEO);
    fs.writeFileSync(
      path.join(workspaceRoot, slug, 'render.json'),
      `${JSON.stringify({ engine: 'ffmpeg', output, duration: 9 }, null, 2)}\n`,
    );
    return output;
  }

  test('writes one folder per target, says how many, and reaches no section', async () => {
    const { tool, seen, workspaceRoot } = makeTool({ settings: {}, probes: { pexels: 'no key', pixabay: 'no key', tts: 'no key', music: 'no key', ...SIDEWAYS } });
    for (const [name, content] of [['timeline', TIMELINE], ['publish', PUBLISH]]) {
      const written = await call(tool, { operation: 'artifact_write', slug: 'demo', name, content });
      assert.equal(written.isError, undefined, textOf(written));
    }
    const output = renderInto(workspaceRoot, 'demo');

    const result = await call(tool, { operation: 'publish_package', slug: 'demo' });

    assert.equal(result.isError, undefined, textOf(result));
    const text = textOf(result);
    assert.match(text, /^video_assets · publish_package · demo$/m);
    assert.match(text, /^2 packages · 9:16 · 1080x1920 · 9 s$/m, 'the count and the shape are said once');
    assert.match(text, /^- youtube-shorts · captions required$/m);
    assert.match(text, /^- tiktok · captions required$/m);
    assert.match(text, /Nothing was uploaded and nothing was scheduled/, 'a package is never an upload');
    assert.deepEqual(result.details.targets, ['youtube-shorts', 'tiktok']);
    assert.equal(result.details.packages.length, 2);

    for (const id of ['youtube-shorts', 'tiktok']) {
      const dir = path.join(workspaceRoot, 'demo', 'publish', id);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['description.txt', 'final.mp4', 'metadata.json', 'tags.txt', 'thumbnail.json']);
      assert.equal(fs.readFileSync(path.join(dir, 'final.mp4')).equals(VIDEO), true, `${id} holds the render's own bytes`);
      const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
      assert.equal(metadata.target, id);
      assert.equal(metadata.video, 'final.mp4');
      assert.equal(metadata.captions_required, true);
    }
    assert.equal(fs.readFileSync(output).equals(VIDEO), true, 'the render is left where the composer wrote it');
    assert.deepEqual(seen.writeDefault, [], 'no section is probed, so no first-run default is written');
    assert.equal(seen.runs.length, 0, 'no child process');
    assert.equal(seen.fetches.length, 0, 'no network');
    for (const [name, count] of Object.entries(seen.handlers)) assert.equal(count, 0, `${name} was never called`);
  });

  test('refuses the publication stage when the render is not there yet', async () => {
    const { tool } = makeTool({ settings: { video: 'pexels' } });
    const result = await call(tool, { operation: 'publish_package', slug: 'demo' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'The render artifact has not been written yet, so nothing was packaged.');
  });
});
