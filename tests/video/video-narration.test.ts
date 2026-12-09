'use strict';
// T3 (S3 — video-generation): narration — `piper` locally, Azure, ElevenLabs and Google on a ready key.
//
// Contract under test:
// - `narrate({provider, voice, sections, sample, cache, run, probe, getKey, fetch, installRoot})`
//   answers `{provider, voice, sample, sections}` with ONE entry per requested section:
//   `{id, digest, path, kind:'audio', source:'tts:<provider>', voice, duration, licence}`. The bytes
//   land in the INJECTED asset cache through `cache.put`, and the entry names the cache file the
//   cache verified, so a rerun resolves the same bytes (S6). Nothing is manifested here: T15 writes
//   `assets.json`.
// - Every dependency is injected — `run`, `fetch`, `probe`, `getKey`, `cache` — so no test here
//   reaches the network, needs a key or spawns a binary, and the provider is a parameter the caller
//   chooses (the model-facing layer never exposes it).
// - `piper` gets ONE fixed argv — `--model` with the installed `<voice>.onnx` under `installRoot`,
//   `--output_file` with a scratch wav — and the text travels on stdin through the runner's `input`
//   option: never in argv, never through a shell. The voice must be ONE installed id under
//   `installRoot/voices/`, so a traversal is refused before anything runs, and the module removes
//   its own scratch directory whether the run worked or not.
// - Delivery cues are applied PER PROVIDER. The six cue keys are this slice's own vocabulary:
//   `rate`, `intensity`, `stress_words`, `lead_in_seconds`, `tail_seconds`, `markup_text`. `piper`
//   gets punctuation and segment splitting only; Azure gets exact SSML with `prosody` from rate and
//   intensity, `break` tags from the two pauses, `emphasis` around each stress word, and EVERY text
//   node XML-escaped; ElevenLabs gets clean punctuated text and the rate mapped onto its 0.7..1.2
//   speed range. `markup_text`, when present, is used instead of the section text for the provider
//   that accepts markup (Azure) and is still escaped: it is a text node, never markup of its own.
//   A `delivery` that carries a key outside that vocabulary — including an earlier name of one of
//   these cues — is a malformed cue object and is refused.
// - An Azure key is stored as `<region>:<key>`; anything else is refused with the one sentence that
//   names that form and never echoes the value, and the host stays pinned under
//   `tts.speech.microsoft.com`. 401, 403, 429, 5xx and every other status each answer ONE fixed
//   sentence, and every body is bounded.
// - `sample: true` narrates ONLY the first section it is given and says so in `sample`.
// - A key never reaches a thrown error, a returned sentence, an entry, a `source` or a sidecar.
// - The API facts here (URLs, headers, the output formats, the model id) are NOT verified against a
//   live service: this suite has no network.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { createCache } = require('../../lib/video-generation/cache.ts');
const { MESSAGES, PROVIDERS, narrate, speedForRate } = require('../../lib/video-generation/narration.ts');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-narration-')));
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

// --- fixtures --------------------------------------------------------------------------------

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const VOICE_ID = 'en_US-lessac-medium';
const MODEL_NAME = `${VOICE_ID}.onnx`;
const MODEL_BYTES = Buffer.from('fixture-voice-model-bytes');
const CONFIG_BYTES = Buffer.from('fixture-voice-config-bytes');

/** The refusal this slice states, asserted by code and by the whole sentence. */
function refusal(code, message?) {
  return (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  };
}

/**
 * An INSTALL ROOT (`<agentDir>/video/models`, injected by the caller) with one installed piper
 * voice: the record `store.isInstalled` reads, beside the model and its config.
 */
function installRootFixture(parent, overrides = {}) {
  const root = path.join(parent, 'agent', 'video', 'models');
  const dir = path.join(root, 'voices', VOICE_ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MODEL_NAME), MODEL_BYTES);
  fs.writeFileSync(path.join(dir, `${MODEL_NAME}.json`), CONFIG_BYTES);
  fs.writeFileSync(path.join(dir, 'voice.json'), `${JSON.stringify({
    id: VOICE_ID,
    files: [
      { name: MODEL_NAME, bytes: MODEL_BYTES.length, sha256: sha(MODEL_BYTES) },
      { name: `${MODEL_NAME}.json`, bytes: CONFIG_BYTES.length, sha256: sha(CONFIG_BYTES) },
    ],
    licence: 'CC BY 4.0',
    ...overrides,
  }, null, 2)}\n`);
  return root;
}

/** A cache root of its own beside the install root, both under one scratch directory. */
function world() {
  const base = scratchDir();
  return {
    base,
    cache: createCache({ root: path.join(base, 'cache') }),
    installRoot: installRootFixture(base),
  };
}

const modelFile = (installRoot) => path.join(installRoot, 'voices', VOICE_ID, MODEL_NAME);

const SECTIONS = [
  { id: 'scene-1', text: 'Night falls over the harbour.' },
  { id: 'scene-2', text: 'A gull cries over the pier.' },
];

/** Every file under a directory, relative, read as bytes and as text. */
function filesUnder(root) {
  const found = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(target);
      else found.push(target);
    }
  };
  walk(root);
  return found;
}

// --- the injected seams ----------------------------------------------------------------------

/**
 * The piper runner. It records every call, writes the wav the argv names from the text on stdin
 * (unless `write` is false), and answers `{status, stdout, stderr, error}` like the package's own
 * `execFile` seam. Nothing is spawned.
 */
function fakeRun(behaviour: any = {}) {
  const calls = [];
  const run = async (bin, argv, options) => {
    calls.push({ bin, argv, options });
    const status = behaviour.status === undefined ? 0 : behaviour.status;
    if (status !== 0) return { status, stdout: '', stderr: 'failed', error: null };
    if (behaviour.write === false) return { status, stdout: '', stderr: '', error: null };
    const target = argv[argv.indexOf('--output_file') + 1];
    const bytes = behaviour.bytes === undefined ? Buffer.from(`wav:${options.input}`, 'utf8') : behaviour.bytes;
    fs.writeFileSync(target, bytes);
    return { status, stdout: '', stderr: '', error: null };
  };
  run.calls = calls;
  return run;
}

/** The injected duration probe: seconds, or an object carrying them. */
function fakeProbe(answer) {
  const calls = [];
  const probe = async (file) => {
    calls.push(file);
    return typeof answer === 'function' ? answer(calls.length - 1, file) : answer;
  };
  probe.calls = calls;
  return probe;
}

function headerBag(headers) {
  const map = new Map();
  for (const [name, value] of Object.entries(headers || {})) map.set(name.toLowerCase(), String(value));
  return { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) };
}

/** An audio answer shaped like the `fetch` Response this module reads: a status and a body. */
function audioResponse(bytes, options: any = {}) {
  return {
    status: options.status === undefined ? 200 : options.status,
    headers: headerBag(options.headers || { 'content-type': 'audio/wav' }),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(calls.length - 1, url, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

/** The injected key resolver of one provider, recording which service was asked for. */
function fakeGetKey(answers) {
  const calls = [];
  const getKey = async (service) => {
    calls.push(service);
    const answer = answers[service];
    return answer === undefined ? null : answer;
  };
  getKey.calls = calls;
  return getKey;
}

// The base URL and headers the Azure contract pins, stated once here so every case reads the same.
const AZURE_KEY = 'eastus:s3cr3t-key-value';
const AZURE_URL = 'https://eastus.tts.speech.microsoft.com/cognitiveservices/v1';
const ELEVENLABS_KEY = 's3cr3t-eleven-key';
const ELEVENLABS_VOICE = '21m00Tcm4TlvDq8ikWAM';
const ELEVENLABS_URL = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE}?output_format=mp3_44100_128`;

/** The SSML envelope every Azure body carries, with the body the cues build inside it. */
function azureSsml(voice, body) {
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">'
    + `<voice name="${voice}">${body}</voice></speak>`;
}

// --- the closed provider list ----------------------------------------------------------------

describe('the narration providers', () => {
  test('are exactly piper, azure, elevenlabs and google', () => {
    assert.deepEqual([...PROVIDERS], ['piper', 'azure', 'elevenlabs', 'google']);
  });

  test('refuses an unknown provider before touching anything', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    await assert.rejects(
      () => narrate({
        provider: 'openai', voice: VOICE_ID, sections: SECTIONS, cache, run, probe: fakeProbe(1), installRoot,
      }),
      refusal('provider_unknown', MESSAGES.provider_unknown),
    );
    assert.equal(run.calls.length, 0);
    assert.deepEqual(filesUnder(cache.root), []);
  });
});

// --- piper -----------------------------------------------------------------------------------

describe('the piper provider', () => {
  test('runs one fixed argv and puts the text on stdin only', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const section = { id: 'scene-1', text: 'Night falls over the harbour.' };

    await narrate({
      provider: 'piper', voice: VOICE_ID, sections: [section], cache, run, probe: fakeProbe(2.5), installRoot,
    });

    assert.equal(run.calls.length, 1);
    const [call] = run.calls;
    assert.equal(call.bin, 'piper');
    const wav = call.argv[3];
    assert.deepEqual(call.argv, ['--model', modelFile(installRoot), '--output_file', wav]);
    assert.equal(path.isAbsolute(wav), true);
    assert.equal(path.extname(wav), '.wav');
    // The text travels on stdin through the runner's own option, never in the argv.
    assert.equal(call.options.input, 'Night falls over the harbour.');
    assert.equal(call.argv.some((arg) => arg.includes('Night')), false, 'no part of the text is an argument');
    assert.equal(Number.isInteger(call.options.timeoutMs), true);
    assert.ok(call.options.timeoutMs > 0);
    // The module removes the scratch directory it made.
    assert.equal(fs.existsSync(path.dirname(wav)), false);
  });

  test('stores the wav in the cache and answers one entry per section', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const probe = fakeProbe(2.5);

    const result = await narrate({
      provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run, probe, installRoot,
    });

    assert.equal(result.provider, 'piper');
    assert.equal(result.voice, VOICE_ID);
    assert.equal(result.sample, false);
    assert.equal(result.sections.length, 2);
    assert.deepEqual(result.sections.map((entry) => entry.id), ['scene-1', 'scene-2']);

    const [first] = result.sections;
    assert.equal(first.kind, 'audio');
    assert.equal(first.source, 'tts:piper');
    assert.equal(first.voice, VOICE_ID);
    assert.equal(first.duration, 2.5);
    assert.equal(first.licence, 'CC BY 4.0');
    assert.match(first.digest, /^[0-9a-f]{64}$/);
    // The entry names the cache's own verified file, and the digest is the bytes' SHA-256.
    assert.equal(first.path, cache.resolve(first.digest));
    assert.equal(cache.has(first.digest), true);
    assert.equal(sha(fs.readFileSync(first.path)), first.digest);
    assert.equal(probe.calls.length, 2);
    assert.equal(probe.calls[0], first.path);
    // Two sections of different text are two cache entries.
    assert.notEqual(result.sections[0].digest, result.sections[1].digest);
  });

  test('answers the duration the probe reports, as seconds or as an object', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const bare = await narrate({
      provider: 'piper',
      voice: VOICE_ID,
      sections: [SECTIONS[0]],
      cache,
      run,
      probe: fakeProbe(1.25),
      installRoot,
    });
    assert.equal(bare.sections[0].duration, 1.25);
    const wrapped = await narrate({
      provider: 'piper',
      voice: VOICE_ID,
      sections: [SECTIONS[1]],
      cache,
      run,
      probe: fakeProbe(() => ({ duration: 3 })),
      installRoot,
    });
    assert.equal(wrapped.sections[0].duration, 3);
  });

  test('keeps one cache entry for the same text and no second one for a rerun', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const once = await narrate({
      provider: 'piper', voice: VOICE_ID, sections: [SECTIONS[0], SECTIONS[0]], cache, run, probe: fakeProbe(2), installRoot,
    });
    assert.equal(once.sections[0].digest, once.sections[1].digest);
    assert.equal(filesUnder(cache.root).filter((file) => file.endsWith('.json')).length, 1);
    const again = await narrate({
      provider: 'piper', voice: VOICE_ID, sections: [SECTIONS[0]], cache, run, probe: fakeProbe(2), installRoot,
    });
    assert.equal(again.sections[0].digest, once.sections[0].digest);
    assert.equal(filesUnder(cache.root).filter((file) => file.endsWith('.json')).length, 1);
  });

  test('refuses a voice id that is not one installed id, before running anything', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    for (const voice of ['../' + VOICE_ID, 'voices/x', '', 'en_US lessac', '.', '..', 7]) {
      await assert.rejects(
        () => narrate({ provider: 'piper', voice, sections: SECTIONS, cache, run, probe: fakeProbe(1), installRoot }),
        refusal('voice_invalid', 'A narration voice must be one installed id: a single path segment of letters, digits, dots, dashes and underscores.'),
      );
    }
    assert.equal(run.calls.length, 0);
    assert.deepEqual(filesUnder(cache.root), []);
  });

  test('refuses a voice that is not installed under the install root', async () => {
    const base = scratchDir();
    const cache = createCache({ root: path.join(base, 'cache') });
    const run = fakeRun();
    await assert.rejects(
      () => narrate({
        provider: 'piper', voice: 'en_GB-alba-medium', sections: SECTIONS, cache, run, probe: fakeProbe(1),
        installRoot: installRootFixture(base),
      }),
      refusal('piper_missing', 'That piper voice is not installed; install it with /video-generation.'),
    );
    assert.equal(run.calls.length, 0);
  });

  test('refuses an installed voice that records no model file', async () => {
    const base = scratchDir();
    const installRoot = path.join(base, 'agent', 'video', 'models');
    const dir = path.join(installRoot, 'voices', VOICE_ID);
    fs.mkdirSync(dir, { recursive: true });
    const config = Buffer.from('only-a-config');
    fs.writeFileSync(path.join(dir, `${MODEL_NAME}.json`), config);
    fs.writeFileSync(path.join(dir, 'voice.json'), `${JSON.stringify({
      id: VOICE_ID,
      files: [{ name: `${MODEL_NAME}.json`, bytes: config.length, sha256: sha(config) }],
      licence: 'CC BY 4.0',
    }, null, 2)}\n`);
    const cache = createCache({ root: path.join(base, 'cache') });
    const run = fakeRun();
    await assert.rejects(
      () => narrate({ provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run, probe: fakeProbe(1), installRoot }),
      refusal('piper_model_missing', 'That installed piper voice records no model file, so it cannot narrate.'),
    );
    assert.equal(run.calls.length, 0);
  });

  test('applies the cues as punctuation and segment splitting, and nothing else', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const cue = {
      id: 'scene-1',
      text: 'Night falls over the harbour',
      delivery: { stress_words: ['falls'], lead_in_seconds: 2, tail_seconds: 0.2 },
    };
    await narrate({ provider: 'piper', voice: VOICE_ID, sections: [cue], cache, run, probe: fakeProbe(2), installRoot });
    // The stress word becomes a segment of its own, the closing pause is the lightest mark and
    // the opening one the heaviest: punctuation and segments, which is all a text-only voice takes.
    assert.equal(run.calls[0].options.input, '… Night\nfalls\nover the harbour,');

    // rate and intensity are not expressible in punctuation, so they change nothing for piper.
    const paced = fakeRun();
    await narrate({
      provider: 'piper',
      voice: VOICE_ID,
      sections: [{ ...cue, delivery: { ...cue.delivery, rate: 1, intensity: 0 } }],
      cache,
      run: paced,
      probe: fakeProbe(2),
      installRoot,
    });
    assert.equal(paced.calls[0].options.input, '… Night\nfalls\nover the harbour,');
  });

  test('closes a plain text with a full stop and keeps an existing one', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    await narrate({
      provider: 'piper',
      voice: VOICE_ID,
      sections: [{ id: 'a', text: '  Night   falls  ' }, { id: 'b', text: 'Night falls.' }],
      cache,
      run,
      probe: fakeProbe(1),
      installRoot,
    });
    assert.equal(run.calls[0].options.input, 'Night falls.');
    assert.equal(run.calls[1].options.input, 'Night falls.');
  });

  test('refuses a run that reported a failure and keeps no entry', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun({ status: 1 });
    await assert.rejects(
      () => narrate({ provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run, probe: fakeProbe(1), installRoot }),
      refusal('run_failed', 'The narration could not be synthesized; the provider reported a failure.'),
    );
    assert.deepEqual(filesUnder(cache.root), []);
    // The scratch directory is removed on the failing path too.
    assert.equal(fs.existsSync(path.dirname(run.calls[0].argv[3])), false);
  });

  test('refuses a run that wrote no audio', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun({ write: false });
    await assert.rejects(
      () => narrate({ provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run, probe: fakeProbe(1), installRoot }),
      refusal('run_failed', 'The narration could not be synthesized; the provider reported a failure.'),
    );
    assert.deepEqual(filesUnder(cache.root), []);
  });
});

// --- azure -----------------------------------------------------------------------------------

describe('the azure provider', () => {
  test('posts the exact SSML with the pinned headers', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    const result = await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: [SECTIONS[0]],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ azure: AZURE_KEY }),
      probe: fakeProbe(4),
      installRoot,
    });

    assert.equal(fetchImpl.calls.length, 1);
    const [call] = fetchImpl.calls;
    assert.equal(call.url, AZURE_URL);
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.redirect, 'error');
    assert.deepEqual(call.init.headers, {
      'Ocp-Apim-Subscription-Key': 's3cr3t-key-value',
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
    });
    assert.equal(call.init.body, azureSsml('en-US-AvaNeural', 'Night falls over the harbour.'));
    // The key travels in its own header, never in the URL.
    assert.equal(call.url.includes('s3cr3t'), false);

    assert.equal(result.provider, 'azure');
    assert.equal(result.voice, 'en-US-AvaNeural');
    assert.equal(result.sections[0].source, 'tts:azure');
    assert.equal(result.sections[0].duration, 4);
    assert.equal(sha(fs.readFileSync(result.sections[0].path)), result.sections[0].digest);
  });

  test('resolves the key once for the whole batch', async () => {
    const { cache, installRoot } = world();
    const getKey = fakeGetKey({ azure: AZURE_KEY });
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: SECTIONS,
      cache,
      fetch: fetchImpl,
      getKey,
      probe: fakeProbe(2),
      installRoot,
    });
    assert.deepEqual(getKey.calls, ['azure']);
    assert.equal(fetchImpl.calls.length, 2);
  });

  test('escapes every text node, including quotes and a bare ampersand', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: [{ id: 'scene-1', text: 'Fish & chips <b>cost</b> "5" <more> \'quoted\'' }],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ azure: AZURE_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    const { body } = fetchImpl.calls[0].init;
    assert.equal(
      body,
      azureSsml('en-US-AvaNeural', 'Fish &amp; chips &lt;b&gt;cost&lt;/b&gt; &quot;5&quot; &lt;more&gt; &apos;quoted&apos;'),
    );
    // Nothing that could open an element of its own survives unescaped.
    assert.equal(body.includes('<b>'), false);
    assert.equal(body.includes('<more>'), false);
  });

  test('builds prosody, breaks and emphasis from the cues', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: [{
        id: 'scene-1',
        text: 'Night falls over the harbour.',
        delivery: {
          rate: 0.5,
          intensity: 0.5,
          lead_in_seconds: 0.3,
          tail_seconds: 2,
          stress_words: ['harbour'],
        },
      }],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ azure: AZURE_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    assert.equal(
      fetchImpl.calls[0].init.body,
      azureSsml(
        'en-US-AvaNeural',
        '<break time="300ms"/><prosody rate="0%" volume="0dB">Night falls over the '
          + '<emphasis level="strong">harbour</emphasis>.</prosody><break time="2000ms"/>',
      ),
    );
  });

  test('carries the extremes of rate and intensity into the prosody', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: [{ id: 'slow', text: 'Hello.', delivery: { rate: 0, intensity: 0 } }, { id: 'fast', text: 'Hello.', delivery: { rate: 1, intensity: 1 } }],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ azure: AZURE_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    assert.equal(
      fetchImpl.calls[0].init.body,
      azureSsml('en-US-AvaNeural', '<prosody rate="-30%" volume="-6dB">Hello.</prosody>'),
    );
    assert.equal(
      fetchImpl.calls[1].init.body,
      azureSsml('en-US-AvaNeural', '<prosody rate="+20%" volume="+6dB">Hello.</prosody>'),
    );
  });

  test('uses the markup text instead of the text, still as an escaped text node', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: [{
        id: 'scene-1',
        text: 'A boat & a gull.',
        delivery: { markup_text: 'A bo-at and a gull <sic>.' },
      }],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ azure: AZURE_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    assert.equal(
      fetchImpl.calls[0].init.body,
      azureSsml('en-US-AvaNeural', 'A bo-at and a gull &lt;sic&gt;.'),
    );
  });

  test('parses <region>:<key> and refuses anything else without echoing it', async () => {
    const { cache, installRoot } = world();
    const bad = [
      'eastus-s3cr3t',
      ':s3cr3t',
      'EastUS:s3cr3t',
      'us east:s3cr3t',
      'east.us:s3cr3t',
      'eastus:',
    ];
    for (const key of bad) {
      const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
      const failure = await narrate({
        provider: 'azure',
        voice: 'en-US-AvaNeural',
        sections: SECTIONS,
        cache,
        fetch: fetchImpl,
        getKey: fakeGetKey({ azure: key }),
        probe: fakeProbe(1),
        installRoot,
      }).then(() => null, (error) => error);
      assert.ok(failure instanceof WorkspaceError, `expected a refusal for ${JSON.stringify(key)}`);
      assert.equal(failure.code, 'azure_key_invalid');
      assert.equal(failure.message, 'An Azure speech key is stored as <region>:<key>; store it again with /login.');
      // Neither the value nor the region it carried reaches the sentence.
      assert.equal(failure.message.includes('s3cr3t'), false);
      assert.equal(failure.message.includes('eastus'), false);
      assert.equal(fetchImpl.calls.length, 0);
    }
    assert.deepEqual(filesUnder(cache.root), []);
  });

  test('refuses a voice that is not one Azure voice name', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    for (const voice of ['en US Ava', 'en_US_Ava', 'en-US-Ava<Neural>', 7]) {
      await assert.rejects(
        () => narrate({
          provider: 'azure',
          voice,
          sections: SECTIONS,
          cache,
          fetch: fetchImpl,
          getKey: fakeGetKey({ azure: AZURE_KEY }),
          probe: fakeProbe(1),
          installRoot,
        }),
        refusal('azure_voice_invalid', 'An Azure voice must be one voice name of letters, digits and dashes.'),
      );
    }
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('refuses a missing key with one sentence naming the provider and /video-generation', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('azure-wav')));
    await assert.rejects(
      () => narrate({
        provider: 'azure',
        voice: 'en-US-AvaNeural',
        sections: SECTIONS,
        cache,
        fetch: fetchImpl,
        getKey: fakeGetKey({}),
        probe: fakeProbe(1),
        installRoot,
      }),
      refusal('azure_key_missing', 'Azure narration needs an API key; configure the tts section with /video-generation.'),
    );
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('maps each status answer to its own fixed sentence', async () => {
    const { cache, installRoot } = world();
    const cases = [
      [401, 'unauthorized', 'Azure refused the API key (401); store a valid key with /login.'],
      [403, 'forbidden', 'Azure refused the request (403); check the account and its key with /login.'],
      [429, 'rate_limited', 'Azure is rate limiting requests (429); narrate again later.'],
      [500, 'server_error', 'Azure reported a server error (5xx); narrate again later.'],
      [503, 'server_error', 'Azure reported a server error (5xx); narrate again later.'],
      [418, 'http_failed', 'Azure answered a status narration does not accept.'],
    ];
    for (const [status, code, message] of cases) {
      const fetchImpl = fakeFetch(() => audioResponse(Buffer.from(''), { status }));
      await assert.rejects(
        () => narrate({
          provider: 'azure',
          voice: 'en-US-AvaNeural',
          sections: SECTIONS,
          cache,
          fetch: fetchImpl,
          getKey: fakeGetKey({ azure: AZURE_KEY }),
          probe: fakeProbe(1),
          installRoot,
        }),
        refusal(code, message),
      );
      assert.equal(fetchImpl.calls.length, 1);
    }
    assert.deepEqual(filesUnder(cache.root), []);
  });

  test('refuses an answer that failed to arrive and one with no audio', async () => {
    const { cache, installRoot } = world();
    const thrown = fakeFetch(() => {
      throw new Error('socket closed');
    });
    await assert.rejects(
      () => narrate({
        provider: 'azure',
        voice: 'en-US-AvaNeural',
        sections: SECTIONS,
        cache,
        fetch: thrown,
        getKey: fakeGetKey({ azure: AZURE_KEY }),
        probe: fakeProbe(1),
        installRoot,
      }),
      refusal('fetch_failed', 'Azure narration could not reach its service.'),
    );
    const empty = fakeFetch(() => audioResponse(Buffer.alloc(0)));
    await assert.rejects(
      () => narrate({
        provider: 'azure',
        voice: 'en-US-AvaNeural',
        sections: SECTIONS,
        cache,
        fetch: empty,
        getKey: fakeGetKey({ azure: AZURE_KEY }),
        probe: fakeProbe(1),
        installRoot,
      }),
      refusal('body_invalid', 'Azure answered no audio bytes, so nothing was kept.'),
    );
    assert.deepEqual(filesUnder(cache.root), []);
  });

  test('bounds the body by what it declares and by what it delivers', async () => {
    const { cache, installRoot } = world();
    const declared = fakeFetch(() => audioResponse(Buffer.from('azure-wav'), {
      headers: { 'content-type': 'audio/wav', 'content-length': String(64 * 1024 * 1024) },
    }));
    await assert.rejects(
      () => narrate({
        provider: 'azure',
        voice: 'en-US-AvaNeural',
        sections: SECTIONS,
        cache,
        fetch: declared,
        getKey: fakeGetKey({ azure: AZURE_KEY }),
        probe: fakeProbe(1),
        installRoot,
      }),
      refusal('body_too_large', 'Azure answered more bytes than narration accepts, so nothing was kept.'),
    );
    const oversized = fakeFetch(() => audioResponse(Buffer.alloc(33 * 1024 * 1024)));
    await assert.rejects(
      () => narrate({
        provider: 'azure',
        voice: 'en-US-AvaNeural',
        sections: SECTIONS,
        cache,
        fetch: oversized,
        getKey: fakeGetKey({ azure: AZURE_KEY }),
        probe: fakeProbe(1),
        installRoot,
      }),
      refusal('body_too_large', 'Azure answered more bytes than narration accepts, so nothing was kept.'),
    );
    assert.deepEqual(filesUnder(cache.root), []);
  });
});

// --- elevenlabs ------------------------------------------------------------------------------

describe('the elevenlabs provider', () => {
  test('posts the exact URL and JSON body', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('mp3-bytes')));
    const result = await narrate({
      provider: 'elevenlabs',
      voice: ELEVENLABS_VOICE,
      sections: [SECTIONS[0]],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ elevenlabs: ELEVENLABS_KEY }),
      probe: fakeProbe(6),
      installRoot,
    });

    const [call] = fetchImpl.calls;
    assert.equal(call.url, ELEVENLABS_URL);
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.redirect, 'error');
    assert.deepEqual(call.init.headers, {
      'xi-api-key': ELEVENLABS_KEY,
      'Content-Type': 'application/json',
    });
    assert.deepEqual(JSON.parse(call.init.body), {
      text: 'Night falls over the harbour.',
      model_id: 'eleven_multilingual_v2',
    });
    assert.equal(call.url.includes(ELEVENLABS_KEY), false);
    assert.equal(result.sections[0].source, 'tts:elevenlabs');
    assert.equal(result.sections[0].voice, ELEVENLABS_VOICE);
    assert.equal(result.sections[0].duration, 6);
  });

  test('maps rate onto the provider speed range 0.7..1.2', async () => {
    assert.equal(speedForRate(0), 0.7);
    assert.equal(speedForRate(0.25), 0.85);
    assert.equal(speedForRate(0.5), 1);
    assert.equal(speedForRate(0.75), 1.1);
    assert.equal(speedForRate(1), 1.2);

    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('mp3-bytes')));
    await narrate({
      provider: 'elevenlabs',
      voice: ELEVENLABS_VOICE,
      sections: [
        { id: 'slow', text: 'Hello.', delivery: { rate: 0 } },
        { id: 'fastest', text: 'Hello.', delivery: { rate: 1 } },
      ],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ elevenlabs: ELEVENLABS_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    assert.equal(JSON.parse(fetchImpl.calls[0].init.body).voice_settings.speed, 0.7);
    assert.equal(JSON.parse(fetchImpl.calls[1].init.body).voice_settings.speed, 1.2);
    // Without a rate the body is exactly the two fields the contract states.
    const plain = fakeFetch(() => audioResponse(Buffer.from('mp3-bytes')));
    await narrate({
      provider: 'elevenlabs',
      voice: ELEVENLABS_VOICE,
      sections: [SECTIONS[0]],
      cache,
      fetch: plain,
      getKey: fakeGetKey({ elevenlabs: ELEVENLABS_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    assert.deepEqual(Object.keys(JSON.parse(plain.calls[0].init.body)).sort(), ['model_id', 'text']);
  });

  test('sends clean punctuated text and never markup', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('mp3-bytes')));
    await narrate({
      provider: 'elevenlabs',
      voice: ELEVENLABS_VOICE,
      sections: [{
        id: 'scene-1',
        text: 'Night falls over the harbour',
        delivery: { stress_words: ['falls'], tail_seconds: 2, markup_text: '<break time="9s"/>' },
      }],
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ elevenlabs: ELEVENLABS_KEY }),
      probe: fakeProbe(1),
      installRoot,
    });
    const { text } = JSON.parse(fetchImpl.calls[0].init.body);
    assert.equal(text, 'Night\nfalls\nover the harbour…');
    assert.equal(text.includes('<'), false);
  });

  test('refuses a voice that is not letters and digits, and a missing key', async () => {
    const { cache, installRoot } = world();
    const fetchImpl = fakeFetch(() => audioResponse(Buffer.from('mp3-bytes')));
    for (const voice of ['21m00Tcm-4Tlv', 'voice/id', '', 7]) {
      await assert.rejects(
        () => narrate({
          provider: 'elevenlabs',
          voice,
          sections: SECTIONS,
          cache,
          fetch: fetchImpl,
          getKey: fakeGetKey({ elevenlabs: ELEVENLABS_KEY }),
          probe: fakeProbe(1),
          installRoot,
        }),
        refusal('elevenlabs_voice_invalid', 'An ElevenLabs voice must be one voice id of letters and digits.'),
      );
    }
    await assert.rejects(
      () => narrate({
        provider: 'elevenlabs',
        voice: ELEVENLABS_VOICE,
        sections: SECTIONS,
        cache,
        fetch: fetchImpl,
        getKey: fakeGetKey({}),
        probe: fakeProbe(1),
        installRoot,
      }),
      refusal('elevenlabs_key_missing', 'ElevenLabs narration needs an API key; configure the tts section with /video-generation.'),
    );
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('maps its status answers with its own name in the sentence', async () => {
    const { cache, installRoot } = world();
    const cases = [
      [401, 'unauthorized', 'ElevenLabs refused the API key (401); store a valid key with /login.'],
      [429, 'rate_limited', 'ElevenLabs is rate limiting requests (429); narrate again later.'],
      [502, 'server_error', 'ElevenLabs reported a server error (5xx); narrate again later.'],
    ];
    for (const [status, code, message] of cases) {
      const fetchImpl = fakeFetch(() => audioResponse(Buffer.alloc(0), { status }));
      await assert.rejects(
        () => narrate({
          provider: 'elevenlabs',
          voice: ELEVENLABS_VOICE,
          sections: SECTIONS,
          cache,
          fetch: fetchImpl,
          getKey: fakeGetKey({ elevenlabs: ELEVENLABS_KEY }),
          probe: fakeProbe(1),
          installRoot,
        }),
        refusal(code, message),
      );
    }
  });
});

// --- the sample gate -------------------------------------------------------------------------

describe('the sample gate', () => {
  test('narrates only the first section it is given and says so', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const result = await narrate({
      provider: 'piper',
      voice: VOICE_ID,
      sections: SECTIONS,
      sample: true,
      cache,
      run,
      probe: fakeProbe(2),
      installRoot,
    });
    assert.equal(result.sample, true);
    assert.equal(result.sections.length, 1);
    assert.equal(result.sections[0].id, 'scene-1');
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].options.input, SECTIONS[0].text);
  });

  test('reports sample false for a whole batch', async () => {
    const { cache, installRoot } = world();
    const result = await narrate({
      provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run: fakeRun(), probe: fakeProbe(2), installRoot,
    });
    assert.equal(result.sample, false);
    assert.equal(result.sections.length, 2);
  });
});

// --- the shared refusals ---------------------------------------------------------------------

describe('the shared contract', () => {
  test('refuses a section list that is not a list of sections with an id and a text', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const bad = [
      undefined,
      null,
      'scene-1',
      {},
      [{ text: 'no id' }],
      [{ id: '', text: 'blank id' }],
      [{ id: 'scene-1' }],
      [{ id: 'scene-1', text: '   ' }],
      [{ id: 'scene-1', text: 7 }],
      [],
    ];
    for (const sections of bad) {
      await assert.rejects(
        () => narrate({ provider: 'piper', voice: VOICE_ID, sections, cache, run, probe: fakeProbe(1), installRoot }),
        refusal('sections_invalid', 'Narration needs a list of sections, each with an id and a text.'),
      );
    }
    assert.equal(run.calls.length, 0);
  });

  test('refuses a malformed delivery and accepts an absent or empty one', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const cases = [
      ['fast', 'delivery_invalid', 'A section delivery must be an object of delivery cues.'],
      [{ rate: 2 }, 'rate_invalid', 'A delivery rate must be a number from 0 to 1.'],
      [{ rate: 'fast' }, 'rate_invalid', 'A delivery rate must be a number from 0 to 1.'],
      [{ intensity: -1 }, 'intensity_invalid', 'A delivery intensity must be a number from 0 to 1.'],
      [{ lead_in_seconds: -0.5 }, 'pause_invalid', 'A delivery pause must be a number of seconds that is zero or greater.'],
      [{ tail_seconds: '2s' }, 'pause_invalid', 'A delivery pause must be a number of seconds that is zero or greater.'],
      [{ stress_words: 'harbour' }, 'stress_words_invalid', 'Delivery stress words must be a list of words.'],
      [{ stress_words: ['  '] }, 'stress_words_invalid', 'Delivery stress words must be a list of words.'],
      [{ markup_text: 42 }, 'markup_text_invalid', 'A delivery markup text must be a non-empty string.'],
      [{ markup_text: '  ' }, 'markup_text_invalid', 'A delivery markup text must be a non-empty string.'],
    ];
    for (const [delivery, code, message] of cases) {
      await assert.rejects(
        () => narrate({
          provider: 'piper', voice: VOICE_ID, sections: [{ id: 'scene-1', text: 'Hello.', delivery }], cache, run, probe: fakeProbe(1), installRoot,
        }),
        refusal(code, message),
      );
    }
    assert.equal(run.calls.length, 0);

    for (const delivery of [undefined, null, {}, { rate: 0 }, { intensity: 1, stress_words: [] }]) {
      await narrate({
        provider: 'piper', voice: VOICE_ID, sections: [{ id: 'scene-1', text: 'Hello.', delivery }], cache, run, probe: fakeProbe(1), installRoot,
      });
    }
    assert.equal(run.calls.length, 5);
  });

  test('refuses a cue object that still carries an earlier key name', async () => {
    const { cache, installRoot } = world();
    const run = fakeRun();
    const earlier = [
      { pace: 0.5 },
      { energy: 0.5 },
      { emphasis_words: ['harbour'] },
      { pause_before_seconds: 0.5 },
      { pause_after_seconds: 0.5 },
      { provider_text: 'A markup text.' },
      // A valid cue beside the stale key is still a malformed cue object: the vocabulary is closed.
      { rate: 0.5, pace: 0.5 },
    ];
    for (const delivery of earlier) {
      await assert.rejects(
        () => narrate({
          provider: 'piper', voice: VOICE_ID, sections: [{ id: 'scene-1', text: 'Hello.', delivery }], cache, run, probe: fakeProbe(1), installRoot,
        }),
        refusal('delivery_invalid', 'A section delivery must be an object of delivery cues.'),
      );
    }
    assert.equal(run.calls.length, 0);
    assert.deepEqual(filesUnder(cache.root), []);
  });

  test('refuses a missing voice', async () => {
    const { cache, installRoot } = world();
    for (const provider of PROVIDERS) {
      await assert.rejects(
        () => narrate({
          provider,
          voice: undefined,
          sections: SECTIONS,
          cache,
          run: fakeRun(),
          fetch: fakeFetch(() => audioResponse(Buffer.from('x'))),
          getKey: fakeGetKey({ azure: AZURE_KEY, elevenlabs: ELEVENLABS_KEY }),
          probe: fakeProbe(1),
          installRoot,
        }),
        refusal('voice_missing', 'Narration needs a voice for the provider it uses.'),
      );
    }
  });

  test('refuses a missing injected dependency before doing anything', async () => {
    const { cache, installRoot } = world();
    const base = {
      provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run: fakeRun(), probe: fakeProbe(1), installRoot,
    };
    const azureBase = {
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: SECTIONS,
      cache,
      fetch: fakeFetch(() => audioResponse(Buffer.from('x'))),
      getKey: fakeGetKey({ azure: AZURE_KEY }),
      probe: fakeProbe(1),
      installRoot,
    };
    await assert.rejects(() => narrate({ ...base, cache: undefined }), refusal('cache_invalid'));
    await assert.rejects(() => narrate({ ...base, probe: undefined }), refusal('probe_invalid'));
    await assert.rejects(() => narrate({ ...base, run: undefined }), refusal('runner_invalid'));
    await assert.rejects(() => narrate({ ...azureBase, fetch: undefined }), refusal('fetch_invalid'));
    await assert.rejects(() => narrate({ ...azureBase, getKey: undefined }), refusal('get_key_invalid'));
    assert.deepEqual(filesUnder(cache.root), []);
  });

  test('refuses a duration the probe cannot read', async () => {
    const { cache, installRoot } = world();
    await assert.rejects(
      () => narrate({
        provider: 'piper', voice: VOICE_ID, sections: SECTIONS, cache, run: fakeRun(), probe: fakeProbe('long'), installRoot,
      }),
      refusal('probe_failed', 'The narrated audio duration could not be read.'),
    );
    await assert.rejects(
      () => narrate({
        provider: 'piper',
        voice: VOICE_ID,
        sections: SECTIONS,
        cache,
        run: fakeRun(),
        probe: () => Promise.reject(new Error('no ffprobe')),
        installRoot,
      }),
      refusal('probe_failed', 'The narrated audio duration could not be read.'),
    );
  });

  test('never lets a key reach an error, an entry, a source or a sidecar', async () => {
    const { cache, installRoot } = world();
    const key = 'eastus:s3cr3t-key-value';
    const fetchImpl = fakeFetch((index) => audioResponse(Buffer.from(`azure-wav-${index}`)));
    const result = await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: SECTIONS,
      cache,
      fetch: fetchImpl,
      getKey: fakeGetKey({ azure: key }),
      probe: fakeProbe(2),
      installRoot,
    });

    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('s3cr3t'), false);
    assert.equal(serialized.includes(key), false);
    assert.equal(result.sections[0].source, 'tts:azure');

    const files = filesUnder(cache.root);
    assert.equal(files.length, 4, 'two audio files and their two sidecars');
    for (const file of files) {
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.includes(Buffer.from('s3cr3t')), false, `${path.basename(file)} holds no key`);
      assert.equal(bytes.toString('utf8').includes('Ocp-Apim-Subscription-Key'), false);
    }
    const sidecars = files.filter((file) => file.endsWith('.json')).map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
    for (const sidecar of sidecars) {
      assert.equal(sidecar.source, 'tts:azure');
      assert.equal(JSON.stringify(sidecar).includes('s3cr3t'), false);
    }
    // A refusal raised after a request carries no key either.
    const failed = fakeFetch(() => audioResponse(Buffer.alloc(0), { status: 401 }));
    const error = await narrate({
      provider: 'azure',
      voice: 'en-US-AvaNeural',
      sections: SECTIONS,
      cache,
      fetch: failed,
      getKey: fakeGetKey({ azure: key }),
      probe: fakeProbe(2),
      installRoot,
    }).then(() => null, (thrown) => thrown);
    assert.equal(error.message.includes('s3cr3t'), false);
    assert.equal(error.stack.includes('s3cr3t'), false);
  });
});
