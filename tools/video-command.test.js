'use strict';
// T12 (S8 — video-generation): `/video-generation`, the ONE configuration surface of this slice.
//
// Driven through the registered handler and TWO fake hosts: one whose `ui.custom` mounts the picker
// component (raw keys in, `render()` lines out, `done(value)` closing it) and one that only offers
// `ui.select`. Every dependency is injected — the settings reader and writer, the readiness probe,
// the installer and the service names — so no test reads the person's settings, reaches the
// network, runs a binary, or holds a key. The one deliberate exception is the untrusted-project
// refusal: that sentence belongs to `settings.js`, so the test drives the REAL writer and a fake
// could not prove it.
//
// What the tests pin:
// - the four sections in catalog order with their effective option and state;
// - a section's options with their label, state and the stored `[global default]` /
//   `[project default]` marks;
// - `d` writes `{document:'global'}` and `s` `{document:'project'}`, with exactly the section key
//   and the option id, and neither key does anything on the section screen;
// - an option that is not ready is refused with the one fixed sentence naming it and its state;
// - a project write is refused while the project is untrusted, with the sentence of settings.js,
//   and nothing lands on disk;
// - `enter` on a not-installed local option asks for the confirmation that states size and licence
//   and installs only when it is accepted; `enter` on a local option with no pinned catalog entry
//   says so and installs nothing; `enter` on an option with no key names its `/login` entry;
//   `enter` on a ready option says how to make it a default;
// - the first run stores the first ready option of every section through `resolve.preflight`,
//   exactly once, and never writes from a render;
// - escape closes the picker with nothing written;
// - the `ui.select` fallback walks section, option, action with the same rules;
// - a host with no picker at all answers `no-ui`, and a host that fails to draw it gets ONE fixed
//   sentence through the registered handler, never a stack.
//
// Every fixture is a scratch OS temp directory outside the worktree and is removed in `after`.

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const auth = require('../lib/video-generation/auth.js');
const piperEngine = require('../lib/video-generation/piper/engine.js');
const piperInstall = require('../lib/video-generation/piper/install.js');
const piperCatalog = require('../lib/video-generation/piper/catalog.js');
const { createInstaller, createVideoCommandDeps } = require('../lib/video-generation/command.js');
const {
  MESSAGES,
  progressLines,
  registerVideoGenerationCommand,
  runVideoGenerationCommand,
} = require('../lib/video-generation/command.js');
const settings = require('../lib/video-generation/settings.js');

const UP = '\u001b[A';
const DOWN = '\u001b[B';
const ENTER = '\r';
const ESCAPE = '\u001b';

const UNTRUSTED_PROJECT = 'The project video settings document is used only when Pi trusts this project.';

const scratch = [];
function scratchDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
}

after(() => {
  for (const dir of scratch) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

async function waitFor(predicate, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// One tick past the microtask queue, for the paths whose only observable effect is that nothing
// happened: a declined confirmation writes nothing and notices nothing.
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

// The two settings documents as this command reads them: the global block on its own, and the
// merged block project over global. `write` mirrors `settings.writeVideoSetting`'s own rule, so a
// write is visible to the next read exactly as the real document would be.
function settingsStore({ global = {}, project } = {}) {
  const state = {
    global: { ...global },
    project: project === undefined ? { ...global } : { ...project },
  };
  return {
    state,
    read: () => ({ global: { ...state.global }, effective: { ...state.global, ...state.project } }),
    write(entry) {
      const target = entry.document === 'project' ? state.project : state.global;
      target[entry.key] = entry.value;
    },
  };
}

/**
 * The host. `ui.custom` mounts the factory the way Pi does — the component is built synchronously
 * with a `done` that resolves the overlay promise — and `ui.select` answers from a queue a test
 * fills. Every notice, confirmation, install, status line and render request is recorded.
 */
function createHost(options = {}) {
  const store = options.store ?? settingsStore();
  const states = options.states ?? {};
  const confirmation = options.confirmation ?? null;
  const confirmAnswer = options.confirmAnswer ?? true;

  const mounts = [];
  const notices = [];
  const writes = [];
  const confirms = [];
  const installs = [];
  const statuses = [];
  const selects = [];
  const answers = [];
  const renders = [];
  const cwd = scratchDir('odd-video-command-project-');

  const deps = {
    readSettings: options.readSettings ?? store.read,
    writeSetting: options.writeSetting ?? (async (entry) => {
      writes.push(entry);
      store.write(entry);
      return { ...entry, path: path.join(cwd, '.pi', 'settings.json') };
    }),
    probe: options.probe ?? (async (optionId) => states[optionId] ?? 'unconfigured'),
    installer: {
      confirmation: async (optionId) => (typeof confirmation === 'function' ? confirmation(optionId) : confirmation),
      install: async (optionId, installOptions) => {
        installs.push({ optionId, options: installOptions });
        if (typeof options.install === 'function') await options.install(optionId, installOptions);
      },
    },
    serviceNames: auth.SERVICES,
  };

  const ui = {
    notify: (text, level) => { notices.push({ text, level }); },
    confirm: async (title, detail) => {
      confirms.push({ title, detail });
      return confirmAnswer;
    },
    setStatus: (key, text) => { statuses.push({ key, text }); },
    custom: (factory) => new Promise((resolve) => {
      const tui = { requestRender: () => { renders.push(true); } };
      const component = factory(tui, { fg: (_role, text) => text, bg: (_role, text) => text, bold: (text) => text }, {}, (value) => resolve(value));
      mounts.push({ component, options });
    }),
    select: async (title, lines) => {
      selects.push({ title, options: [...lines] });
      return answers.shift();
    },
  };

  return {
    store,
    deps,
    ui,
    cwd,
    mounts,
    notices,
    writes,
    confirms,
    installs,
    statuses,
    selects,
    answers,
    renders,
    ctx: { cwd, isProjectTrusted: () => true, ui },
  };
}

async function openPicker(host) {
  const pending = runVideoGenerationCommand({ ctx: host.ctx, deps: host.deps });
  await waitFor(() => host.mounts.length === 1, 'the picker to mount');
  return { pending, component: host.mounts[0].component };
}

// The rendered rows as a person reads them: the cursor mark is a drawing, not a label.
function rows(component, width = 100) {
  return component.render(width).map((row) => row.replace(/^[▸ ]+/, ''));
}

function rowStartingWith(component, prefix) {
  return rows(component).find((row) => row.startsWith(prefix)) ?? '';
}

// A ready option everywhere, so only the settings of a test decide what `preflight` writes.
const ALL_READY = Object.freeze({
  pexels: 'ready',
  pixabay: 'ready',
  piper: 'ready',
  azure: 'ready',
  elevenlabs: 'ready',
  freesound: 'ready',
  synth: 'ready',
  ffmpeg: 'ready',
  hyperframes: 'ready',
});

const STORED = Object.freeze({ video: 'pexels', tts: 'piper', music: 'synth', engine: 'ffmpeg' });

async function openTtsSection(host) {
  const opened = await openPicker(host);
  opened.component.handleInput(DOWN);
  opened.component.handleInput(ENTER);
  return opened;
}

describe('/video-generation registration', () => {
  test('registers the one command and answers false, silently, without registerCommand', () => {
    assert.equal(registerVideoGenerationCommand({}), false);
    assert.equal(registerVideoGenerationCommand(null), false);

    const commands = new Map();
    const pi = { registerCommand: (name, spec) => commands.set(name, spec) };
    assert.equal(registerVideoGenerationCommand(pi), true);
    assert.deepEqual([...commands.keys()], ['video-generation']);
    assert.equal(typeof commands.get('video-generation').handler, 'function');
    assert.equal(typeof commands.get('video-generation').description, 'string');
    assert.match(commands.get('video-generation').description, /default/);
  });
});

describe('the picker screen', () => {
  test('lists the four sections in catalog order with their effective option and state', async () => {
    const host = createHost({
      store: settingsStore({ global: { video: 'pixabay', tts: 'azure', music: 'freesound', engine: 'ffmpeg' } }),
      states: { ...ALL_READY, pixabay: 'no key', freesound: 'no key', piper: 'not installed' },
    });
    const { pending, component } = await openPicker(host);

    const lines = rows(component);
    assert.equal(lines[0], 'video-generation');
    assert.equal(lines[1], 'Video · Pixabay · no key');
    assert.equal(lines[2], 'Text to speech · Azure · ready');
    assert.equal(lines[3], 'Music · Freesound · no key');
    assert.equal(lines[4], 'Engine · ffmpeg · ready');
    assert.equal(lines[5], '↑/↓ move · enter open · esc close');
    assert.deepEqual(host.writes, [], 'a stored choice is never replaced');

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('shows an option row with its state and the stored global and project defaults', async () => {
    const host = createHost({
      store: settingsStore({
        global: { video: 'pexels', tts: 'azure', music: 'synth', engine: 'ffmpeg' },
        project: { video: 'pexels', tts: 'elevenlabs', music: 'synth', engine: 'ffmpeg' },
      }),
      states: { ...ALL_READY, piper: 'not installed' },
    });
    const { pending, component } = await openTtsSection(host);

    const lines = rows(component);
    assert.equal(lines[0], 'video-generation · Text to speech');
    assert.equal(lines[1], 'Piper · not installed');
    assert.equal(lines[2], 'Azure · ready · [global default]');
    assert.equal(lines[3], 'ElevenLabs · ready · [project default]');
    assert.match(lines[4], /d global default/);
    assert.match(lines[4], /s project default/);
    assert.match(lines[4], /enter install or configure/);
    assert.match(lines[4], /esc close/);

    // `enter` on a ready option says how to make it a default and writes nothing.
    component.handleInput(DOWN);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the ready notice');
    assert.equal(host.notices[0].text, MESSAGES.ready('Azure'));
    assert.deepEqual(host.writes, []);

    component.handleInput(ESCAPE);
    await pending;
  });

  test('escape closes the picker and writes nothing', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    const { pending, component } = await openPicker(host);

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
    assert.deepEqual(host.writes, []);
    assert.deepEqual(host.notices, []);
  });
});

describe('the two default keys', () => {
  test('d writes the global default and s the project default, and only on an option row', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    const { pending, component } = await openPicker(host);

    component.handleInput('d');
    component.handleInput('s');
    await settle();
    assert.deepEqual(host.writes, [], 'the section screen writes nothing');

    component.handleInput(DOWN);
    component.handleInput(ENTER);
    component.handleInput('d');
    await waitFor(() => host.notices.length === 1, 'the global write');

    assert.deepEqual(host.writes[0], { document: 'global', key: 'tts', value: 'piper' });
    assert.equal(host.notices[0].text, MESSAGES.global_saved('tts', 'Piper'));
    assert.equal(host.notices[0].level, undefined);

    component.handleInput('s');
    await waitFor(() => host.notices.length === 2, 'the project write');
    assert.deepEqual(host.writes[1], { document: 'project', key: 'tts', value: 'piper' });
    assert.equal(host.notices[1].text, MESSAGES.project_saved('tts', 'Piper'));

    // The rows are read again after a write, so the marks follow the documents. A project value
    // equal to the global one reads as the global default: the value in effect is that one.
    assert.equal(rowStartingWith(component, 'Piper · ready'), 'Piper · ready · [global default]');

    component.handleInput(ESCAPE);
    await pending;
  });

  test('a not-ready option is refused for both keys with the one fixed sentence', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput('d');
    await waitFor(() => host.notices.length === 1, 'the global refusal');
    component.handleInput('s');
    await waitFor(() => host.notices.length === 2, 'the project refusal');

    const refusal = MESSAGES.not_ready('Piper', 'not installed');
    assert.equal(refusal, 'Piper is not installed, so it cannot be the default; nothing was changed.');
    assert.equal(host.notices[0].text, refusal);
    assert.equal(host.notices[1].text, refusal);
    assert.deepEqual(host.writes, []);

    component.handleInput(ESCAPE);
    await pending;
  });

  test('a project default is refused while the project is untrusted, with the sentence of settings.js', async () => {
    const projectDir = scratchDir('odd-video-command-untrusted-');
    const env = { PI_CODING_AGENT_DIR: scratchDir('odd-video-command-agent-') };
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      writeSetting: (entry) => settings.writeVideoSetting({
        ...entry,
        ctx: { cwd: projectDir, isProjectTrusted: () => false },
        env,
      }),
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput('s');
    await waitFor(() => host.notices.length === 1, 'the untrusted refusal');

    assert.equal(host.notices[0].text, UNTRUSTED_PROJECT);
    assert.equal(host.notices[0].level, 'error');
    assert.equal(fs.existsSync(path.join(projectDir, '.pi', 'settings.json')), false);

    component.handleInput(ESCAPE);
    await pending;
  });
});

describe('enter on an option row', () => {
  const confirmation = { lines: ['Download: 12 MB', 'Licence: MIT'] };

  test('installs a local option after the confirmation that states size and licence', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation,
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the install');

    assert.equal(host.confirms.length, 1);
    assert.equal(host.confirms[0].title, 'Install Piper?');
    assert.equal(host.confirms[0].detail, 'Download: 12 MB\nLicence: MIT');
    assert.equal(host.installs.length, 1);
    assert.equal(host.installs[0].optionId, 'piper');
    assert.equal(typeof host.installs[0].options.signal.aborted, 'boolean');
    assert.equal(host.installs[0].options.signal.aborted, false);
    assert.equal(typeof host.installs[0].options.onProgress, 'function');
    assert.equal(host.notices[0].text, MESSAGES.installed('Piper'));
    assert.deepEqual(host.writes, []);
    // A host with the overlay seam shows the run in a progress overlay over the picker, and the
    // overlay is closed when the install ends; the status key is released too.
    assert.equal(host.mounts.length, 2, 'the progress overlay mounts over the picker');
    assert.deepEqual(host.mounts[1].component.render(80), ['Downloading Piper', 'esc cancel']);
    assert.deepEqual(host.statuses.at(-1), { key: 'video-generation', text: undefined });

    component.handleInput(ESCAPE);
    await pending;
  });

  test('installs nothing when the confirmation is declined', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation,
      confirmAnswer: false,
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput(ENTER);
    await waitFor(() => host.confirms.length === 1, 'the declined confirmation');
    await settle();

    assert.equal(host.installs.length, 0);
    assert.deepEqual(host.notices, []);
    assert.deepEqual(host.writes, []);
    assert.equal(rowStartingWith(component, 'Piper'), 'Piper · not installed · [global default]');

    component.handleInput(ESCAPE);
    await pending;
  });

  test('states the missing installer sentence when no engine, no row and no installer answer', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: null,
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the missing installer notice');

    assert.equal(host.notices[0].text, piperEngine.missingInstallerSentence(piperCatalog.currentPlatform()));
    assert.equal(host.notices[0].level, 'error');
    assert.deepEqual(host.confirms, []);
    assert.deepEqual(host.installs, []);
    assert.deepEqual(host.writes, []);

    component.handleInput(ESCAPE);
    await pending;
  });

  test('tells a person with no key which /login entry to choose and asks for nothing', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, azure: 'no key' },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(DOWN);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the no-key notice');

    assert.equal(host.notices[0].text, MESSAGES.no_key('Azure', auth.SERVICES.azure.keyName));
    assert.equal(host.notices[0].text, 'Azure has no key: run /login and choose "Azure speech key".');
    assert.match(host.notices[0].text, /\/login/);
    assert.deepEqual(host.confirms, []);
    assert.deepEqual(host.installs, []);
    assert.deepEqual(host.writes, []);

    component.handleInput(ESCAPE);
    await pending;
  });
});

describe('the first run', () => {
  test('stores the first ready option of every section once, through preflight', async () => {
    const host = createHost({
      store: settingsStore({ global: {}, project: {} }),
      states: { ...ALL_READY, freesound: 'no key' },
    });
    const { pending, component } = await openPicker(host);

    assert.deepEqual(host.writes, [
      { document: 'global', key: 'video', value: 'pexels' },
      { document: 'global', key: 'tts', value: 'piper' },
      { document: 'global', key: 'music', value: 'synth' },
      { document: 'global', key: 'engine', value: 'ffmpeg' },
    ]);

    // The rows are re-read after the write, so the picker shows what is now the default, and no
    // later paint writes again.
    assert.equal(rows(component)[1], 'Video · Pexels · ready');
    assert.equal(rows(component)[3], 'Music · Local synth · ready');
    component.render(120);
    component.handleInput(DOWN);
    component.handleInput(UP);
    component.handleInput(ENTER);
    component.handleInput(ESCAPE);
    await pending;
    assert.equal(host.writes.length, 4);
  });
});

describe('a host without the overlay seam', () => {
  test('walks section, option and action through ui.select with the same rules', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    delete host.ui.custom;
    host.answers.push(
      'Text to speech · Piper · ready',
      'Piper · ready · [global default]',
      'Set as global default',
    );

    const result = await runVideoGenerationCommand({ ctx: host.ctx, deps: host.deps });

    assert.deepEqual(result, { ok: true, cancelled: false });
    assert.equal(host.mounts.length, 0);
    assert.equal(host.selects.length, 3);
    assert.deepEqual(host.selects[0].options, [
      'Video · Pexels · ready',
      'Text to speech · Piper · ready',
      'Music · Local synth · ready',
      'Engine · ffmpeg · ready',
      'Cancel',
    ]);
    assert.deepEqual(host.selects[1].options, [
      'Piper · ready · [global default]',
      'Azure · ready',
      'ElevenLabs · ready',
      'Cancel',
    ]);
    assert.deepEqual(host.selects[2].options, [
      'Set as global default',
      'Set as project default',
      'Install or configure',
      'Cancel',
    ]);
    assert.deepEqual(host.writes, [{ document: 'global', key: 'tts', value: 'piper' }]);
    assert.equal(host.notices[0].text, MESSAGES.global_saved('tts', 'Piper'));
  });

  test('answers no-ui when neither seam exists, without touching a dependency', async () => {
    const touched = [];
    const deps = {
      readSettings: () => { touched.push('readSettings'); throw new Error('unused'); },
      writeSetting: () => { touched.push('writeSetting'); throw new Error('unused'); },
      probe: async () => { touched.push('probe'); return 'ready'; },
      installer: {},
      serviceNames: auth.SERVICES,
    };
    const result = await runVideoGenerationCommand({ ctx: { cwd: scratchDir('odd-video-command-noui-'), ui: {} }, deps });
    assert.deepEqual(result, { ok: false, cancelled: false, reason: 'no-ui' });
    assert.deepEqual(touched, []);
  });
});

describe('a host that cannot draw the picker', () => {
  test('gets ONE fixed sentence from the registered handler, never a stack', async () => {
    const commands = new Map();
    const pi = { registerCommand: (name, spec) => commands.set(name, spec) };
    const notices = [];
    const deps = {
      readSettings: () => ({ global: { ...STORED }, effective: { ...STORED } }),
      writeSetting: async (entry) => ({ ...entry, path: '/x' }),
      probe: async () => 'ready',
      installer: {},
      serviceNames: auth.SERVICES,
    };
    registerVideoGenerationCommand(pi, deps);

    const ctx = {
      cwd: scratchDir('odd-video-command-fail-'),
      ui: {
        custom: () => { throw new Error('boom: /a/private/path'); },
        notify: (text, level) => notices.push({ text, level }),
      },
    };
    await commands.get('video-generation').handler('', ctx);

    assert.deepEqual(notices, [{ text: MESSAGES.picker_failed, level: 'error' }]);
    assert.doesNotMatch(notices[0].text, /boom/);
    assert.doesNotMatch(notices[0].text, /private/);
  });
});

describe('the confirmation and the refusals the installer hands back', () => {
  test('the real deps answer the confirmation from the pinned row, provenance included', async () => {
    // No fake here: the factory the command is registered with, asked the way the picker asks it.
    const cwd = scratchDir('odd-video-command-pinned-');
    const deps = createVideoCommandDeps({
      ctx: { cwd, modelRegistry: {} },
      pi: undefined,
      env: { PI_CODING_AGENT_DIR: path.join(cwd, 'agent') },
      resolveEngine: async () => null,
    });
    const answer = await deps.installer.confirmation('piper');
    const row = piperCatalog.binaryEntryOf(piperCatalog.currentPlatform(), piperCatalog.CATALOG);
    assert.equal(answer.mode, 'native');
    const rowLines = piperInstall.confirmationLines(row);
    assert.deepEqual(answer.lines.slice(0, rowLines.length), rowLines, 'the row own lines come first, not a restatement');
    for (const voice of piperCatalog.CATALOG.voices) {
      for (const file of voice.files) {
        assert.ok(answer.lines.some((line) => line.includes(file.name)), `and every voice file the install will fetch is named: ${file.name}`);
      }
    }
    const detail = answer.lines.join('\n');
    assert.ok(detail.includes(row.asset), `names the asset: ${detail}`);
    assert.ok(detail.includes(String(row.sizeBytes)), `states the exact bytes: ${detail}`);
    assert.ok(detail.includes(row.licence), `states the licence: ${detail}`);
    if (row.digestSource === 'measured') assert.ok(/measured/i.test(detail) && detail.includes(row.measuredOn), `states the measured provenance: ${detail}`);
    assert.equal(await deps.installer.confirmation('pexels'), null, 'a section option the catalog does not ship answers nothing');
  });

  test('a refusal that names its own cause reaches the person instead of the generic sentence', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { lines: ['Download: 26 MB', 'Licence: MIT'] },
      install: async () => {
        const { WorkspaceError } = require('../lib/video-generation/errors.js');
        throw new WorkspaceError('c_library_unsupported', 'The piper binary needs a glibc system; this one uses musl, so nothing was installed.');
      },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the refusal');
    assert.equal(host.notices[0].level, 'error');
    assert.equal(host.notices[0].text, 'The piper binary needs a glibc system; this one uses musl, so nothing was installed.');
    component.handleInput(ESCAPE);
    await pending;
  });

  test('any other failure keeps the one generic sentence', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { lines: ['Download: 26 MB', 'Licence: MIT'] },
      install: async () => { throw new Error('socket hang up'); },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the failure');
    assert.equal(host.notices[0].text, MESSAGES.install_failed('Piper'));
    component.handleInput(ESCAPE);
    await pending;
  });
});

// --- the engine-aware install action ---------------------------------------------------------

// The voice rows of a voice-only install: the same three lines per file, with the voice's licence.
function voiceLines(catalog) {
  const lines = [];
  for (const voice of catalog.voices) {
    for (const file of voice.files) lines.push(...piperInstall.confirmationLines({ ...file, licence: voice.licence }));
  }
  return lines;
}

function installingRoot() {
  return path.join(scratchDir('odd-video-command-engine-'), 'models');
}

describe('the install action resolves the engine first', () => {
  test('installs only the voices when a PATH or Python engine already answers', async () => {
    for (const engine of [
      { kind: 'path', bin: 'piper', args: [] },
      { kind: 'python', bin: 'python3', args: ['-m', 'piper_tts'] },
    ]) {
      const voices = [];
      const installer = createInstaller({
        installRoot: installingRoot(),
        catalog: piperCatalog.CATALOG,
        platform: 'linux-x64',
        resolveEngine: async () => engine,
        installBinary: async () => { throw new Error('the binary must not be installed'); },
        installVoice: async (options) => { voices.push(options.voice); return { kind: 'voice' }; },
      });

      const confirmation = await installer.confirmation('piper');
      assert.equal(confirmation.mode, 'voices', engine.kind);
      assert.deepEqual(confirmation.lines, voiceLines(piperCatalog.CATALOG));

      const answer = await installer.install('piper', {});
      assert.equal(answer.mode, 'voices');
      assert.deepEqual(voices, piperCatalog.CATALOG.voices.map((voice) => voice.id));
    }
  });

  test('installs the native binary first, then the voices, when nothing answers on a pinned platform', async () => {
    const calls = [];
    const installer = createInstaller({
      installRoot: installingRoot(),
      catalog: piperCatalog.CATALOG,
      platform: 'linux-x64',
      resolveEngine: async () => null,
      installBinary: async () => { calls.push('binary'); return { kind: 'binary' }; },
      installVoice: async (options) => { calls.push(options.voice); return { kind: 'voice' }; },
    });

    const row = piperCatalog.binaryEntryOf('linux-x64', piperCatalog.CATALOG);
    const confirmation = await installer.confirmation('piper');
    assert.equal(confirmation.mode, 'native');
    const rowLines = piperInstall.confirmationLines(row);
    assert.deepEqual(confirmation.lines.slice(0, rowLines.length), rowLines, 'the confirmation opens with the row own lines');
    assert.ok(confirmation.lines.length > rowLines.length, 'and continues with the voices it will download after the binary');

    await installer.install('piper', {});
    assert.equal(calls[0], 'binary');
    assert.deepEqual(calls.slice(1), piperCatalog.CATALOG.voices.map((voice) => voice.id));
  });

  test('offers nothing, downloads nothing and states the missing installer sentence with no engine, no row and no installer', async () => {
    const installer = createInstaller({
      installRoot: installingRoot(),
      catalog: piperCatalog.CATALOG,
      platform: 'darwin-arm64',
      resolveEngine: async () => null,
      run: async () => ({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') }),
      installBinary: async () => { throw new Error('nothing may be downloaded'); },
      installVoice: async () => { throw new Error('nothing may be downloaded'); },
    });

    assert.equal(await installer.confirmation('piper'), null, 'no engine, no row and no installer pins no download');
    assert.equal(await installer.confirmation('pexels'), null, 'only the piper option installs');

    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
    });
    host.deps.installer = installer;
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the missing installer sentence');

    assert.equal(host.notices[0].text, piperEngine.missingInstallerSentence('darwin-arm64'));
    assert.equal(host.notices[0].text, piperEngine.ENGINE_SENTENCES.missing_installer);
    assert.deepEqual(host.confirms, []);
    assert.deepEqual(host.installs, [], 'the install action is never reached');
    component.handleInput(ESCAPE);
    await pending;
  });

  test('says the voices are downloaded next when only the engine is already there', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { mode: 'voices', lines: ['Download: voice.onnx, 1 byte', 'Licence: MIT'] },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 2, 'the voices-only install');

    assert.deepEqual(host.notices.map((notice) => notice.text), [
      piperEngine.ENGINE_SENTENCES.voice_missing,
      MESSAGES.installed('Piper'),
    ]);
    assert.equal(host.confirms[0].detail, 'Download: voice.onnx, 1 byte\nLicence: MIT');
    assert.equal(host.installs.length, 1);
    component.handleInput(ESCAPE);
    await pending;
  });
});

// --- the engine install the command offers and runs ------------------------------------------

// One engine detector whose answer flips once the install command ran, so the second resolution
// proves the engine was installed by the command and not found beforehand.
function engineInstaller({ runs, voices, command = 'tool' }) {
  let installed = false;
  return createInstaller({
    installRoot: installingRoot(),
    catalog: piperCatalog.CATALOG,
    platform: 'darwin-arm64',
    resolveEngine: async () => (installed ? { kind: 'path', bin: 'piper', args: [] } : null),
    run: async (bin, argv, options) => {
      runs.push({ bin, argv, timeoutMs: options === undefined ? undefined : options.timeoutMs });
      if (bin === 'uv' && argv[0] === command) installed = true;
      return { status: 0, stdout: 'ok\n', stderr: '', error: null };
    },
    installBinary: async () => { throw new Error('no binary archive may be downloaded'); },
    installVoice: async (options) => { voices.push(options.voice); return { kind: 'voice' }; },
  });
}

describe('the engine install', () => {
  test('asks with the exact detected command and, on a yes, runs it and then only the voices', async () => {
    const runs = [];
    const voices = [];
    const installer = engineInstaller({ runs, voices });
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
    });
    host.deps.installer = installer;
    const { pending, component } = await openTtsSection(host);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the engine install');

    assert.equal(host.confirms.length, 1);
    assert.equal(
      host.confirms[0].detail.split('\n')[0],
      'The local voice needs the piper engine; install it with uv tool install --index-url https://pypi.org/simple piper-tts, then run this again.',
      'the confirmation names the exact command the code will run',
    );
    assert.deepEqual(
      runs.find((call) => call.bin === 'uv' && call.argv[0] === 'tool'),
      { bin: 'uv', argv: ['tool', 'install', '--index-url', 'https://pypi.org/simple', 'piper-tts'], timeoutMs: 600000 },
    );
    assert.deepEqual(voices, piperCatalog.CATALOG.voices.map((voice) => voice.id));
    assert.equal(host.notices[0].text, MESSAGES.installed('Piper'));

    // The engine install has no byte total: its overlay is the phase and the command, never a bar.
    assert.equal(host.mounts.length, 2, 'the progress overlay mounts over the picker');
    assert.deepEqual(host.mounts[1].component.render(80), [
      'Installing the piper engine',
      'uv tool install --index-url https://pypi.org/simple piper-tts',
      'esc cancel',
    ]);

    component.handleInput(ESCAPE);
    await pending;
  });

  test('a no runs nothing and leaves the option as it was', async () => {
    const runs = [];
    const voices = [];
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmAnswer: false,
    });
    host.deps.installer = engineInstaller({ runs, voices });
    const { pending, component } = await openTtsSection(host);

    component.handleInput(ENTER);
    await waitFor(() => host.confirms.length === 1, 'the declined engine install');
    await settle();

    assert.deepEqual(runs.map((call) => `${call.bin} ${call.argv.join(' ')}`), ['uv --version'], 'only the detection ran');
    assert.deepEqual(voices, []);
    assert.deepEqual(host.notices, []);
    assert.equal(rowStartingWith(component, 'Piper'), 'Piper · not installed · [global default]');

    component.handleInput(ESCAPE);
    await pending;
  });
});

// --- the progress overlay --------------------------------------------------------------------

describe('the install progress overlay', () => {
  test('draws the phase, the bar, the percentage and the bytes of a binary', () => {
    const total = 26460462;
    assert.deepEqual(
      progressLines({
        phase: 'Downloading',
        component: 'Piper',
        item: 'piper_linux_x86_64.tar.gz',
        receivedBytes: Math.floor(total / 2),
        totalBytes: total,
      }),
      [
        'Downloading Piper · piper_linux_x86_64.tar.gz',
        '██████████░░░░░░░░░░ 50%',
        '13.23 MB of 26.46 MB',
        'esc cancel',
      ],
    );
  });

  test('draws a voice with the voice id as the item', () => {
    assert.deepEqual(
      progressLines({
        phase: 'Downloading',
        component: 'Voice',
        item: 'en_US-lessac-medium',
        receivedBytes: 1000,
        totalBytes: 63206179,
      }),
      [
        'Downloading Voice · en_US-lessac-medium',
        '░░░░░░░░░░░░░░░░░░░░ 0%',
        '1 kB of 63.21 MB',
        'esc cancel',
      ],
    );
  });

  test('draws the extraction and finishing phases over the downloaded total', () => {
    assert.deepEqual(
      progressLines({ phase: 'Extracting', component: 'Piper', item: 'archive.tar.gz', receivedBytes: 10, totalBytes: 10 }),
      ['Extracting Piper · archive.tar.gz', '████████████████████ 100%', '10 B of 10 B', 'esc cancel'],
    );
  });

  test('draws the engine install with no bar, because it has no byte total', () => {
    const lines = progressLines({ phase: 'Installing the piper engine', command: 'pipx install piper-tts' });
    assert.deepEqual(lines, ['Installing the piper engine', 'pipx install piper-tts', 'esc cancel']);
    assert.equal(lines.some((line) => line.includes('░') || line.includes('█')), false);
  });

  test('follows the installer progress and closes with the unchanged notify', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { mode: 'native', lines: ['Download: archive.tar.gz, 10 bytes', 'Licence: MIT'] },
      install: async (_optionId, options) => {
        options.onProgress({ phase: 'Downloading', component: 'Piper', item: 'archive.tar.gz', receivedBytes: 5, totalBytes: 10 });
      },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the install');

    assert.equal(host.notices[0].text, MESSAGES.installed('Piper'));
    assert.equal(host.mounts.length, 2);
    assert.deepEqual(host.mounts[1].component.render(80), [
      'Downloading Piper · archive.tar.gz',
      '██████████░░░░░░░░░░ 50%',
      '5 B of 10 B',
      'esc cancel',
    ]);

    component.handleInput(ESCAPE);
    await pending;
  });

  test('escape cancels the install, closes the overlay and says nothing was installed', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { lines: ['Download: 12 MB', 'Licence: MIT'] },
      install: async (_optionId, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('cancelled')));
      }),
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.mounts.length === 2, 'the progress overlay');

    host.mounts[1].component.handleInput(ESCAPE);
    await waitFor(() => host.notices.length === 1, 'the cancel notice');

    assert.equal(host.notices[0].text, MESSAGES.cancelled);
    assert.equal(host.notices[0].text, 'Installation cancelled; nothing was installed.');
    assert.equal(host.notices[0].level, 'error');
    assert.equal(rowStartingWith(component, 'Piper'), 'Piper · not installed · [global default]');

    component.handleInput(ESCAPE);
    await pending;
  });

  test('a host without the overlay seam gets the same facts through setStatus', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { lines: ['Download: 12 MB', 'Licence: MIT'] },
      install: async (_optionId, options) => {
        options.onProgress({ phase: 'Downloading', component: 'Voice', item: 'en_US-lessac-medium', receivedBytes: 2, totalBytes: 4 });
      },
    });
    const { pending, component } = await openTtsSection(host);
    // The picker is already mounted; from here the host has no overlay seam.
    delete host.ui.custom;

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the install');

    assert.equal(host.notices[0].text, MESSAGES.installed('Piper'));
    assert.ok(host.statuses.some((status) => status.text === 'Downloading Voice · en_US-lessac-medium'));
    assert.deepEqual(host.statuses.at(-1), { key: 'video-generation', text: undefined });

    component.handleInput(ESCAPE);
    await pending;
  });
});

// An installer that does not stop on its own is still a cancel: the command reports it and never
// claims the option was installed.
describe('a cancel that the installer does not observe', () => {
  test('is reported as cancelled and not as installed', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { lines: ['Download: 12 MB', 'Licence: MIT'] },
      install: async (_optionId, options) => new Promise((resolve) => {
        options.signal.addEventListener('abort', () => resolve({ ok: true }));
      }),
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.mounts.length === 2, 'the progress overlay');

    host.mounts[1].component.handleInput(ESCAPE);
    await waitFor(() => host.notices.length === 1, 'the cancel notice');

    assert.equal(host.notices[0].text, MESSAGES.cancelled);
    assert.notEqual(host.notices[0].text, MESSAGES.installed('Piper'));

    component.handleInput(ESCAPE);
    await pending;
  });
});

// --- what the confirmation promises and what the install does ---------------------------------

// The independent verifier of this change found three ways the confirmation could differ from the run
// it authorizes. Each one is a test here, because a sentence that promises less than the code does is
// a consent the person never gave.
describe('the confirmation covers every download it authorizes', () => {
  const piperCatalog = require('../lib/video-generation/piper/catalog.js');
  const piperInstall = require('../lib/video-generation/piper/install.js');

  const voiceFileNames = () => piperCatalog.CATALOG.voices.flatMap(({ files }) => files.map(({ name }) => name));

  test('a native install discloses the voices it downloads after the binary', async () => {
    const installed = [];
    const installer = createInstaller({
      catalog: piperCatalog.CATALOG,
      platform: 'linux-x64',
      resolveEngine: async () => null,
      installBinary: async () => {},
      installVoice: async ({ voice }) => { installed.push(voice); },
    });
    const confirmation = await installer.confirmation('piper');
    assert.equal(confirmation.mode, 'native', 'the native path is the one with a pinned row');
    for (const name of voiceFileNames()) {
      assert.ok(confirmation.lines.some((line) => line.includes(name)),
        `the confirmation names ${name}, so the voices it installs were authorized too`);
    }
    await installer.install('piper');
    assert.deepEqual(installed, piperCatalog.CATALOG.voices.map(({ id }) => id),
      'and the install downloads exactly the voices the confirmation named');
  });

  test('an engine install discloses the voices it downloads after the engine', async () => {
    const installer = createInstaller({
      catalog: piperCatalog.CATALOG,
      platform: 'darwin-arm64',
      resolveEngine: async () => null,
      run: async (bin, argv) => (argv[0] === '--version'
        ? { status: bin === 'uv' ? 0 : 1, stdout: '', stderr: '', error: null }
        : { status: 0, stdout: '', stderr: '', error: null }),
      installBinary: async () => {
        throw new Error('the native path must not run when a tool installs the engine');
      },
      installVoice: async () => {},
    });
    const confirmation = await installer.confirmation('piper');
    assert.equal(confirmation.mode, 'engine', 'with no row the detected installer installs the engine');
    for (const name of voiceFileNames()) {
      assert.ok(confirmation.lines.some((line) => line.includes(name)),
        `the confirmation names ${name}, so the voices that follow the engine were authorized too`);
    }
  });

  test('the command shown is the command run, even when detection would answer differently later', async () => {
    const calls = [];
    let probes = 0;
    let installed = false;
    const installer = createInstaller({
      catalog: piperCatalog.CATALOG,
      platform: 'darwin-arm64',
      resolveEngine: async () => (installed ? { kind: 'path', bin: 'piper', args: [] } : null),
      run: async (bin, argv) => {
        if (argv[0] === '--version') {
          probes += 1;
          // uv answers while the confirmation is drawn, and stops answering afterwards; a second
          // detection would fall through to pipx or to nothing at all.
          return { status: probes === 1 ? 0 : 1, stdout: '', stderr: '', error: null };
        }
        calls.push({ bin, argv });
        installed = true;
        return { status: 0, stdout: '', stderr: '', error: null };
      },
      installBinary: async () => {},
      installVoice: async () => {},
    });
    const confirmation = await installer.confirmation('piper');
    assert.match(confirmation.command, /uv tool install/, 'the confirmation names uv');
    await installer.install('piper');
    assert.equal(calls.length, 1, 'one install, through one tool');
    assert.equal(calls[0].bin, 'uv', 'the tool that was confirmed is the tool that runs');
    assert.deepEqual(calls[0].argv.slice(0, 2), ['tool', 'install'], 'and the subcommand it promised');
  });

  test('the engine install names the index it installs from, on every tool', async () => {
    for (const answer of ['uv', 'pipx']) {
      const calls = [];
      let installed = false;
      const installer = createInstaller({
        catalog: piperCatalog.CATALOG,
        platform: 'darwin-arm64',
        resolveEngine: async () => (installed ? { kind: 'path', bin: 'piper', args: [] } : null),
        run: async (bin, argv) => {
          if (argv[0] === '--version') {
            return { status: bin === answer ? 0 : 1, stdout: '', stderr: '', error: null };
          }
          calls.push({ bin, argv: argv.join(' ') });
          installed = true;
          return { status: 0, stdout: '', stderr: '', error: null };
        },
        installBinary: async () => {},
        installVoice: async () => {},
      });
      await installer.confirmation('piper');
      await installer.install('piper');
      const last = calls[calls.length - 1];
      assert.equal(last.bin, answer, `the ${answer} path ran`);
      assert.match(last.argv, /pypi\.org\/simple/, `${answer} pins the index it installs from`);
      assert.match(last.argv, /piper-tts/, `${answer} installs the pinned package`);
    }
  });

  test('cancelling the engine install reports the cancellation, not a failure', async () => {
    const controller = new AbortController();
    let killedBySignal = false;
    const installer = createInstaller({
      catalog: piperCatalog.CATALOG,
      platform: 'darwin-arm64',
      resolveEngine: async () => null,
      run: async (bin, argv, options) => {
        if (argv[0] === '--version') return { status: bin === 'uv' ? 0 : 1, stdout: '', stderr: '', error: null };
        // The real runner kills its child on abort and answers this; the stub does the same so the
        // command's own mapping is what this test measures.
        killedBySignal = options !== undefined && options.signal === controller.signal;
        controller.abort();
        return { status: null, stdout: '', stderr: '', error: new Error('aborted') };
      },
      installBinary: async () => {},
      installVoice: async () => {},
    });

    await installer.confirmation('piper');
    await assert.rejects(
      () => installer.install('piper', { signal: controller.signal }),
      (error) => error.code === 'install_cancelled' && error.message === MESSAGES.cancelled,
    );
    assert.equal(killedBySignal, true, 'the child seam receives the same signal the person aborted');
  });

  test('a voice confirmation names its file and its size', () => {
    const lines = piperInstall.confirmationLines({
      name: 'es_AR-daniela-high.onnx',
      sizeBytes: 114199011,
      licence: 'MIT',
      digestSource: 'published',
    });
    assert.ok(lines.some((line) => line.includes('es_AR-daniela-high.onnx')), 'the file name is in the line');
    assert.ok(lines.some((line) => line.includes('114199011 bytes')), 'and so is its size');
  });
});
