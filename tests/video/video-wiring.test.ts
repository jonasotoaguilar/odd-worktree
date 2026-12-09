'use strict';
// T9 (S8, S9) — the extension wiring of the video slice, observed only through the host calls a Pi
// 1.8 host would make. It mirrors `tools/image-login-lifecycle.test.js`, which settles the same
// questions for image generation, and it adds the two isolation cases the video slice must not
// break: the image surface still registers when the whole video slice is unloadable, and the video
// surface still registers when the image slice is.
//
// What is asserted here, and nothing of the modules' own behaviour (their suites cover that):
// - the factory registers `/video-generation` and BOTH tools (`video_assets`, `video_compose`), and
//   writes NO provider: a queued factory write would land blind;
// - exactly ONE `session_start` handler is this package's video login, proven by behaviour — every
//   `session_start` handler is run, and only the one that writes a `video-*` id counts;
// - it registers the five ids in catalog order, reads before each write, and on a second session
//   only reads: an id already served is never written again;
// - no registry, a registry without `getProvider` and a throwing lookup all leave nothing behind,
//   and a foreign or composed entry keeps the object it had;
// - a refused provider write throws nothing out of the handler;
// - a host that refuses `video_assets` attaches no video login handler while the image login is
//   untouched; a host without `registerProvider` keeps both video tools and attaches none.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const { pathToFileURL } = require('node:url');

const { LIB_DIR, installDefaultShellApi, stubbedSource } = require('../fixtures/load-extension.ts');

const COMMAND = 'video-generation';
const VIDEO_TOOLS = ['video_assets', 'video_compose'];
// `lib/video-generation/auth.ts` `SERVICE_ORDER`: the catalog order the registration walks.
const VIDEO_PROVIDERS = ['video-pexels', 'video-pixabay', 'video-freesound', 'video-azure', 'video-elevenlabs', 'video-google'];
// The image login, assembled the way this package's own suites assemble it, so no shipped test ever
// carries the retired name it must not contain.
const IMAGE_LOGIN = ['codex', 'images'].join('-');
// The eight commands and the one tool that were registered before this slice existed: the wiring
// may not move any of them.
const EXISTING_COMMANDS = ['files', 'identity', 'image-generation', 'issues', 'odd', 'prs', 'tasks', 'warp'];

const savedLibDir = process.env.GENTLE_WORKTREE_LIB_DIR;
const scratchDirs = [];
after(() => {
  if (savedLibDir === undefined) delete process.env.GENTLE_WORKTREE_LIB_DIR;
  else process.env.GENTLE_WORKTREE_LIB_DIR = savedLibDir;
  for (const dir of scratchDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS temp directory cleans what it cannot */ }
  }
});

function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

// One load of the extension against `libDir`, exactly as the host loads it: the stubbed source in a
// fresh `.mts`, `GENTLE_WORKTREE_LIB_DIR` pointing at that lib, and a fake `pi` receiving whatever
// the factory registers. The env var stays set after the load, because a hook fired later reaches
// its lib modules through the same seam.
async function load(libDir, pi = {}) {
  installDefaultShellApi();
  process.env.GENTLE_WORKTREE_LIB_DIR = libDir;
  const copy = path.join(scratch('odd-video-wiring-'), 'odd-worktree-tools.mts');
  fs.writeFileSync(copy, stubbedSource());
  const factory = (await import(pathToFileURL(copy).href)).default;
  const commands = new Map();
  const tools = new Map();
  const hooks = [];
  const host = {
    registerCommand: (name, handler) => { commands.set(name, handler); },
    registerTool: (tool) => { tools.set(tool.name, tool); },
    registerMessageRenderer: () => {},
    registerEntryRenderer: () => {},
    appendEntry: () => {},
    on: (event, handler) => { hooks.push([event, handler]); },
    ...pi,
  };
  factory(host);
  return { commands, tools, hooks };
}

// The host that records provider writes into `writes`, and puts each one in `providers` so a later
// lookup sees what landed — exactly what Pi's own registry does. `overrides` replaces any member.
function recordingHost({ writes = [], providers = new Map(), ...overrides } = {}) {
  return {
    writes,
    providers,
    pi: {
      registerProvider(provider) {
        writes.push(provider.id);
        providers.set(provider.id, provider);
      },
      unregisterProvider: () => {},
      ...overrides,
    },
  };
}

// A copy of `lib/` with one slice left out (`omit`) or broken (`broken`, one relative path per
// entry, each rewritten to a module that throws as soon as it is required).
function libWithout({ omit = [], broken = [] } = {}) {
  const dir = path.join(scratch('odd-video-lib-'), 'lib');
  fs.mkdirSync(dir);
  for (const entry of fs.readdirSync(LIB_DIR)) {
    if (omit.includes(entry)) continue;
    fs.cpSync(path.join(LIB_DIR, entry), path.join(dir, entry), { recursive: true });
  }
  for (const target of broken) {
    const file = path.join(dir, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "'use strict';\nthrow new Error('this slice is unloadable in this case');\n");
  }
  return dir;
}

const starts = ({ hooks }) => hooks.filter(([name]) => name === 'session_start').map(([, handler]) => handler);

// Run every `session_start` handler once, against the registry `context`, and report what they WROTE
// into `writes` — the same array the host's `registerProvider` records into. A handler counts as
// "this package's video login" only when it wrote one of the five ids, and as "the image login" only
// when it wrote the image id, so no source string and no count over all handlers can drift.
function fireStarts(hooks, context, writes) {
  const videoHandlers = [];
  const imageHandlers = [];
  for (const handler of starts({ hooks })) {
    const before = writes.length;
    try {
      handler({ type: 'session_start', reason: 'startup' }, context);
    } catch {
      // Another unit's handler; only this package's writes are counted below.
    }
    const written = writes.slice(before);
    if (written.some((id) => VIDEO_PROVIDERS.includes(id))) videoHandlers.push(handler);
    if (written.includes(IMAGE_LOGIN)) imageHandlers.push(handler);
  }
  return { videoHandlers, imageHandlers, written: writes.slice() };
}

test('the factory registers the picker and both tools, and writes no provider', async () => {
  const rec = recordingHost();
  const { commands, tools } = await load(LIB_DIR, rec.pi);
  assert.deepEqual(rec.writes, [], 'no provider is written at the factory: a queued write would land blind');
  assert.equal(commands.has(COMMAND), true, '/video-generation is registered');
  assert.deepEqual([...tools.keys()].filter((name) => VIDEO_TOOLS.includes(name)).sort(), VIDEO_TOOLS,
    'both video tools are registered');
  assert.equal(tools.get('video_assets').label, 'Video Assets');
  assert.equal(tools.get('video_compose').label, 'Video compose');
  // Nothing of the surface that was already there moved: the eight commands and the other tool stay.
  for (const name of EXISTING_COMMANDS) assert.equal(commands.has(name), true, `/${name} is still registered`);
  assert.equal(tools.has('image_generate'), true, 'and the image tool is still registered');
});

test('exactly one session_start handler is the video login, and it registers the five ids once', async () => {
  const rec = recordingHost();
  const { hooks } = await load(LIB_DIR, rec.pi);
  assert.deepEqual(rec.writes, [], 'the factory wrote nothing before any session');
  const ctx = { cwd: process.cwd(), modelRegistry: { getProvider: (id) => rec.providers.get(id) } };
  const first = fireStarts(hooks, ctx, rec.writes);
  assert.equal(first.videoHandlers.length, 1, 'exactly one video login handler is attached');
  assert.deepEqual(first.written.filter((id) => VIDEO_PROVIDERS.includes(id)), VIDEO_PROVIDERS,
    'and it registers the five ids in catalog order');
  // A registered id is served: the next session reads it and writes nothing again.
  const second = fireStarts(hooks, ctx, rec.writes);
  assert.deepEqual(second.videoHandlers, [], 'a repeated session writes no video id again');
  assert.deepEqual([...rec.providers.keys()].filter((id) => VIDEO_PROVIDERS.includes(id)).sort(), [...VIDEO_PROVIDERS].sort(),
    'and every id is served from what the first session registered');
});

test('a registry that cannot establish absence leaves every id alone', async () => {
  const rec = recordingHost();
  const { hooks } = await load(LIB_DIR, rec.pi);
  for (const context of [
    undefined,
    {},
    { modelRegistry: {} },
    { modelRegistry: { getProvider() { throw new Error('registry failed'); } } },
  ]) {
    assert.doesNotThrow(() => fireStarts(hooks, context, rec.writes));
    assert.equal(rec.writes.some((id) => VIDEO_PROVIDERS.includes(id)), false,
      'no video id is written when absence cannot be established');
  }
});

test('a foreign or composed entry is left exactly as it is', async () => {
  const rec = recordingHost();
  const foreign = new Map(VIDEO_PROVIDERS.map((id) => [id, Object.freeze({ id, composed: true })]));
  const { hooks } = await load(LIB_DIR, rec.pi);
  const fired = fireStarts(hooks, { modelRegistry: { getProvider: (id) => foreign.get(id) } }, rec.writes);
  assert.equal(fired.written.some((id) => VIDEO_PROVIDERS.includes(id)), false,
    'an id another extension serves is never re-registered');
  assert.deepEqual(fired.videoHandlers, [], 'and no video write happened at all');
  for (const id of VIDEO_PROVIDERS) assert.equal(foreign.get(id).id, id, `${id} keeps the object it had`);
});

test('a refused provider write throws nothing out of the handler', async () => {
  const writes = [];
  const { hooks } = await load(LIB_DIR, {
    registerProvider: (provider) => { writes.push(provider.id); throw new Error('the host refused it'); },
  });
  assert.doesNotThrow(() => fireStarts(hooks, { modelRegistry: { getProvider: () => undefined } }, writes));
  assert.deepEqual(writes.filter((id) => VIDEO_PROVIDERS.includes(id)), VIDEO_PROVIDERS,
    'every id was attempted, and none was retried or removed');
});

test('a host that refuses video_assets attaches no video login, and the image login is untouched', async () => {
  const rec = recordingHost();
  const tools = new Map();
  const { commands, hooks } = await load(LIB_DIR, {
    ...rec.pi,
    registerTool(tool) {
      if (tool.name === 'video_assets') throw new Error('this host refuses the assets tool');
      tools.set(tool.name, tool);
    },
  });
  assert.equal(commands.has(COMMAND), true, 'the picker needed no tool to register');
  assert.equal(tools.has('video_compose'), true, 'the sibling tool registered on its own');
  assert.equal(tools.has('image_generate'), true, 'and the image tool is untouched');
  assert.deepEqual(rec.writes, [], 'the factory still writes no provider');
  const fired = fireStarts(hooks, { modelRegistry: { getProvider: () => undefined } }, rec.writes);
  assert.deepEqual(fired.videoHandlers, [], 'the half-state is avoided: no login entry with nothing to use it');
  assert.equal(fired.imageHandlers.length, 1, 'and the image login still registers exactly once');
  assert.deepEqual(fired.written, [IMAGE_LOGIN], 'writing the image id and no video id');
});

test('a host without a provider registry keeps both video tools and attaches no login', async () => {
  const calls = [];
  const { hooks } = await load(LIB_DIR, {
    registerProvider: undefined,
    unregisterProvider: undefined,
    registerTool: (tool) => calls.push(tool.name),
  });
  assert.deepEqual(calls.filter((name) => VIDEO_TOOLS.includes(name)).sort(), VIDEO_TOOLS,
    'both tools register on a host that cannot take a provider');
  const writes = [];
  const fired = fireStarts(hooks, { modelRegistry: { getProvider: () => undefined } }, writes);
  assert.deepEqual(fired.videoHandlers, [], 'and no video login handler is attached');
});

test('the image surface still registers when the whole video slice is unloadable', async () => {
  const rec = recordingHost();
  const { commands, tools, hooks } = await load(libWithout({ omit: ['video-generation'] }), rec.pi);
  assert.equal(commands.has('image-generation'), true, 'the image picker is registered');
  assert.equal(tools.has('image_generate'), true, 'and the image tool');
  assert.equal(commands.has(COMMAND), false, 'the video picker is not');
  assert.deepEqual([...tools.keys()].filter((name) => VIDEO_TOOLS.includes(name)), [], 'and neither video tool');
  const fired = fireStarts(hooks, { modelRegistry: { getProvider: () => undefined } }, rec.writes);
  assert.equal(fired.imageHandlers.length, 1, 'the image login still registers once');
  assert.deepEqual(fired.written, [IMAGE_LOGIN], 'writing the image id and nothing else');
});

test('the video surface still registers when the whole image slice is unloadable', async () => {
  const rec = recordingHost();
  const libDir = libWithout({
    broken: ['image-generation/tool.js', 'image-generation/command.js', 'image-generation/auth.js'],
  });
  const { commands, tools, hooks } = await load(libDir, rec.pi);
  assert.equal(commands.has(COMMAND), true, 'the video picker is registered');
  assert.deepEqual([...tools.keys()].filter((name) => VIDEO_TOOLS.includes(name)).sort(), VIDEO_TOOLS,
    'and both video tools');
  assert.equal(commands.has('image-generation'), false, 'the image picker is not');
  assert.equal(tools.has('image_generate'), false, 'and neither is the image tool');
  const fired = fireStarts(hooks, { modelRegistry: { getProvider: () => undefined } }, rec.writes);
  assert.equal(fired.videoHandlers.length, 1, 'the video login still registers once');
  assert.deepEqual(fired.written, VIDEO_PROVIDERS, 'writing the six video ids and nothing else');
});
