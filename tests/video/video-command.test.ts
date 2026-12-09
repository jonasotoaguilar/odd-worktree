'use strict';
// T12 (S8 — video-generation): `/video-generation`, the ONE configuration surface of this slice.
//
// Driven through the registered handler and TWO fake hosts: one whose `ui.custom` mounts the picker
// component (raw keys in, `render()` lines out, `done(value)` closing it) and one that only offers
// `ui.select`. Every dependency is injected — the settings reader and writer, the readiness probe,
// the installer and the service names — so no test reads the person's settings, reaches the
// network, runs a binary, or holds a key. The one deliberate exception is the untrusted-project
// refusal: that sentence belongs to `settings.ts`, so the test drives the REAL writer and a fake
// could not prove it.
//
// What the tests pin:
// - the four sections in catalog order with their effective option and state;
// - a section's options with their label and state, the saved default whose scope rides the header;
// - `d` writes `{document:'global'}` and `s` `{document:'project'}`, with exactly the section key
//   and the option id, and neither key does anything on the section screen;
// - an option that is not ready is refused with the one fixed sentence naming it and its state;
// - a project write is refused while the project is untrusted, with the sentence of settings.ts,
//   and nothing lands on disk;
// - `enter` on a not-installed local option asks for the confirmation that states size and licence
//   and installs only when it is accepted; `enter` on a local option with no pinned catalog entry
//   says so and installs nothing; `enter` on an option with no key names its `/login` entry;
//   `enter` on a ready option says how to make it a default;
// - the first run stores the first ready option of every section through `resolve.preflight`,
//   exactly once, and never writes from a render;
// - T9 (S18): enter on an API option with no key fills Pi's editor with `/login <provider id>` and
//   submits it through the injected seam, so Pi's own login panel opens; the host with no editor
//   seam keeps the shipped refusal sentence, inside the panel as well as in the chat;
// - T9 (S19): escape returns from a section's options to the section list and only escape there
//   closes, with the footer of each level saying which (`esc back` / `esc close`);
// - T9 (S21): each section's saved default and its scope ride ONE dim header line per section,
//   a section's saved default and scope ride the option screen's header, and no row carries a
//   `[global default]` / `[project default]` bracket any more;
// - T9 (S22): enter on HyperFrames opens a dialog naming the exact npx command, and a yes runs that
//   same argv and re-probes that one row; every refusal an enter raises is also a line in the panel;
// - T9 (S9): a pool row states its size and its fit word, and one read-only GPU line rides the
//   section header;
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

const auth = require('../../lib/video-generation/auth.ts');
const { sharedConfirmationLines } = require('../../lib/video-generation/install-confirmation.ts');
const piperEngine = require('../../lib/video-generation/piper/engine.ts');
const piperInstall = require('../../lib/video-generation/piper/install.ts');
const piperCatalog = require('../../lib/video-generation/piper/catalog.ts');
const { createInstaller, createVideoCommandDeps } = require('../../lib/video-generation/command.ts');
const wanCatalog = require('../../lib/video-generation/wan/catalog.ts');
const wanInstall = require('../../lib/video-generation/wan/install.ts');
const {
  MESSAGES,
  progressLines,
  registerVideoGenerationCommand,
  runVideoGenerationCommand,
} = require('../../lib/video-generation/command.ts');
const settings = require('../../lib/video-generation/settings.ts');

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

// The two settings documents as this command reads them: the global block on its own, the merged
// block project over global, and the document each key was stored in (S21's scope). `write` mirrors
// `settings.writeVideoSetting`'s own rule, so a write is visible to the next read exactly as the
// real document would be.
function settingsStore({ global = {}, project = {} } = {}) {
  const state = {
    global: { ...global },
    project: { ...project },
  };
  return {
    state,
    read: () => ({
      global: { ...state.global },
      effective: { ...state.global, ...state.project },
      // The project document over the global one: the scope of each key is which document holds it.
      scope: {
        ...Object.fromEntries(Object.keys(state.global).map((key) => [key, 'global'])),
        ...Object.fromEntries(Object.keys(state.project).map((key) => [key, 'project'])),
      },
    }),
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
function createHost(options: any = {}) {
  const store = options.store ?? settingsStore();
  const states = options.states ?? {};
  const confirmation = options.confirmation ?? null;
  const confirmAnswer = options.confirmAnswer ?? true;
  const theme = options.theme === undefined
    ? { fg: (_role, text) => text, bg: (_role, text) => text, bold: (text) => text }
    : options.theme;
  const keybindings = options.keybindings === undefined ? {} : options.keybindings;

  const mounts = [];
  const notices = [];
  const writes = [];
  const confirms = [];
  const installs = [];
  const statuses = [];
  const selects = [];
  const answers = [];
  const renders = [];
  // Pi's own input slot, and the synthetic Enter the one login hand-off pushes into it (S18).
  const editor = [];
  const submits = [];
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
    // A host that states no GPU answers no GPU line; a test that wants one injects the seam.
    ...(options.gpu === undefined ? {} : { gpu: options.gpu }),
    // The submit seam, so no test ever pushes a keystroke into a real terminal: it records whether
    // the editor still held the command the hand-off wrote.
    submitLogin: options.submitLogin ?? ((holds) => { submits.push(holds()); }),
  };

  const ui = {
    notify: (text, level) => { notices.push({ text, level }); },
    confirm: async (title, detail) => {
      confirms.push({ title, detail });
      return confirmAnswer;
    },
    setStatus: (key, text) => { statuses.push({ key, text }); },
    setEditorText: (text) => { editor.push(text); },
    getEditorText: () => editor[editor.length - 1] ?? '',
    custom: (factory) => new Promise((resolve) => {
      const tui = {
        requestRender: () => { renders.push(true); },
        ...(options.terminalRows === undefined ? {} : { terminal: { rows: options.terminalRows } }),
      };
      const component = factory(tui, theme, keybindings, (value) => resolve(value));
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
    editor,
    submits,
    ctx: { cwd, isProjectTrusted: () => true, ui },
  };
}

// The picker mounted, and nothing more: the first frame is on screen while every probe is still out.
async function mountPicker(host) {
  const pending = runVideoGenerationCommand({ ctx: host.ctx, deps: host.deps });
  await waitFor(() => host.mounts.length === 1, 'the picker to mount');
  return { pending, component: host.mounts[0].component };
}

// The picker mounted and its probe pass already settled — every row has its answer and the first-run
// rule has run — which is what a person sees a moment after opening it. The first `render` is what
// starts the pass (a component nobody painted probes nothing), so it is drawn here.
async function openPicker(host) {
  const opened = await mountPicker(host);
  opened.component.render(80);
  await settle();
  return opened;
}

// The rendered frame as a person reads it: the border characters are drawing, not labels. A framed
// row loses the `│ ` and ` │` around it, and its right-hand padding is trimmed.
function frameLines(component, width = 100) {
  return component.render(width).map((line) => (line.startsWith('│') ? line.slice(2, -2).trimEnd() : line));
}

// The same lines with the cursor mark removed: the `▸` is a drawing, not a label.
function rows(component, width = 100) {
  return frameLines(component, width).map((row) => row.replace(/^[▸ ]+/, ''));
}

function rowStartingWith(component, prefix) {
  return rows(component).find((row) => row.startsWith(prefix)) ?? '';
}

// S26: a refusal names a cause the screen does not already carry. It states itself on its own line
// under the list at most, and no row or header may repeat it.
function assertRefusalStatedOnce(component, sentence, width = 220) {
  const stating = rows(component, width).filter((row) => row.includes(sentence));
  assert.ok(stating.length <= 1, `the refusal is stated more than once: ${JSON.stringify(stating)}`);
  if (stating.length === 1) assert.equal(stating[0], sentence, 'the refusal rides its own line');
}

// The detected card of L1, as `detectGpu` reports it: one read-only header line and the pool rows'
// fit word are drawn from it.
const GPU = Object.freeze({
  vendor: 'amd',
  name: 'Radeon RX 9060 XT',
  vramBytes: 17095983104,
  backend: 'vulkan',
  vulkan: Object.freeze({ loader: true, driver: true, icd: Object.freeze([]) }),
  devices: Object.freeze([]),
  cuda: 'not offered',
  note: '',
});

// A ready option everywhere, so only the settings of a test decide what `preflight` writes.
const ALL_READY = Object.freeze({
  pexels: 'ready',
  pixabay: 'ready',
  // T6 (S9, L8): the four local Wan rows, ready everywhere so only the test in hand changes one.
  'wan21-t2v-1.3b-q4': 'ready',
  'wan22-ti2v-5b-q3': 'ready',
  'wan22-ti2v-5b-q4': 'ready',
  'wan22-ti2v-5b-q8': 'ready',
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

// Into one section and onto one option of it: the catalog order is the fixture's.
async function openOption(host, sectionCursor, optionCursor) {
  const opened = await openPicker(host);
  for (let step = 0; step < sectionCursor; step += 1) opened.component.handleInput(DOWN);
  opened.component.handleInput(ENTER);
  for (let step = 0; step < optionCursor; step += 1) opened.component.handleInput(DOWN);
  return opened;
}

// Esc goes back one level (S19), so a test that ends inside a section presses it twice: the first
// press returns to the section list and the second closes the panel.
function closePanel(component) {
  component.handleInput(ESCAPE);
  component.handleInput(ESCAPE);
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
  test('lists the four sections in catalog order with a header line each and a state each', async () => {
    const host = createHost({
      store: settingsStore({ global: { video: 'pixabay', tts: 'azure', music: 'freesound', engine: 'ffmpeg' } }),
      states: { ...ALL_READY, pixabay: 'no key', freesound: 'no key', piper: 'not installed' },
    });
    const { pending, component } = await openPicker(host);

    const lines = rows(component);
    assert.match(lines[0], /^╭─ Video generation · 4 sections/);
    // S21: the saved defaults ride above the list, one dim line per section, with where they come
    // from; the list below carries the section names and their states only.
    assert.equal(lines[1], 'video: pixabay · global');
    assert.equal(lines[2], 'tts: azure · global');
    assert.equal(lines[3], 'music: freesound · global');
    assert.equal(lines[4], 'engine: ffmpeg · global');
    assert.equal(lines[6], 'Video · no key');
    assert.equal(lines[7], 'Text to speech · ready');
    assert.equal(lines[8], 'Music · no key');
    assert.equal(lines[9], 'Engine · ready');
    assert.equal(lines[11], '↑↓ move · enter open · esc close');
    assert.deepEqual(host.writes, [], 'a stored choice is never replaced');

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('an option row carries its state and no bracket default, because the header says which it is', async () => {
    const host = createHost({
      store: settingsStore({
        global: { video: 'pexels', tts: 'azure', music: 'synth', engine: 'ffmpeg' },
        project: { tts: 'elevenlabs' },
      }),
      states: { ...ALL_READY, piper: 'not installed' },
    });
    const { pending, component } = await openTtsSection(host);

    const lines = rows(component);
    assert.match(lines[0], /^╭─ Video generation · Text to speech/);
    assert.equal(lines[1], 'tts: elevenlabs · project', 'the section header states the saved value and its scope');
    assert.equal(lines[3], 'Piper · not installed');
    assert.equal(lines[4], 'Azure · ready');
    assert.equal(lines[5], 'ElevenLabs · ready');
    assert.equal(lines[6], 'Google · unconfigured');
    assert.equal(lines[8], '↑↓ move · enter install/configure · d global · s project · esc back');
    assert.equal(lines.join('\n').includes('[global default]'), false, 'no row repeats a header fact');
    assert.equal(lines.join('\n').includes('[project default]'), false, 'no row repeats a header fact');

    // `enter` on a ready option needs nothing: the row says ready and the footer lists d and s, so
    // S26 makes the key silent instead of describing them.
    component.handleInput(DOWN);
    component.handleInput(ENTER);
    await settle();
    assert.deepEqual(host.notices, [], 'a ready row notifies nothing');
    assert.deepEqual(host.writes, []);

    closePanel(component);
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
    await waitFor(() => host.writes.length === 1, 'the global write');

    assert.deepEqual(host.writes[0], { document: 'global', key: 'tts', value: 'piper' });

    // The header follows the write, which is where the save is stated (S26): no chat line.
    await settle();
    assert.equal(rowStartingWith(component, 'tts: '), 'tts: piper · global');

    component.handleInput('s');
    await waitFor(() => host.writes.length === 2, 'the project write');
    assert.deepEqual(host.writes[1], { document: 'project', key: 'tts', value: 'piper' });

    // S26: the header now carries the saved value and its scope, so the keys notify nothing.
    assert.deepEqual(host.notices, [], 'the header is the one place the save is stated');

    // The rows are read again after a write, so the header follows the documents: `s` wrote the
    // project document, and the option screen says so.
    assert.equal(rowStartingWith(component, 'Piper · ready'), 'Piper · ready');
    assert.equal(rowStartingWith(component, 'tts: '), 'tts: piper · project');

    closePanel(component);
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
    assert.equal(refusal, 'Install Piper with Enter, then press d or s; nothing was changed.');
    assert.equal(host.notices[0].text, refusal);
    assert.equal(host.notices[1].text, refusal);
    assert.deepEqual(host.writes, []);
    // S26: the refusal names the next action and never repeats the state the row shows.
    assert.equal(rows(component).some((row) => row.includes(refusal)), false);
    assert.equal(refusal.includes('not installed'), false);

    closePanel(component);
    await pending;
  });

  test('a project default is refused while the project is untrusted, with the sentence of settings.ts', async () => {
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

    closePanel(component);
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
    await waitFor(() => host.installs.length === 1, 'the install');

    assert.equal(host.confirms.length, 1);
    assert.equal(host.confirms[0].title, 'Install Piper?');
    assert.equal(host.confirms[0].detail, 'Download: 12 MB\nLicence: MIT');
    assert.deepEqual(host.notices, [], 'S26: the row says it is installed, so chat does not');
    assert.equal(host.installs.length, 1);
    assert.equal(host.installs[0].optionId, 'piper');
    assert.equal(typeof host.installs[0].options.signal.aborted, 'boolean');
    assert.equal(host.installs[0].options.signal.aborted, false);
    assert.equal(typeof host.installs[0].options.onProgress, 'function');
    assert.deepEqual(host.writes, []);
    // A host with the overlay seam shows the run in a progress overlay over the picker, and the
    // overlay is closed when the install ends; the status key is released too.
    assert.equal(host.mounts.length, 2, 'the progress overlay mounts over the picker');
    assert.deepEqual(host.mounts[1].component.render(80), ['Downloading Piper', 'esc cancel']);
    assert.deepEqual(host.statuses.at(-1), { key: 'video-generation', text: undefined });

    closePanel(component);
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
    assert.equal(rowStartingWith(component, 'Piper'), 'Piper · not installed');

    closePanel(component);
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

    closePanel(component);
    await pending;
  });

  test('tells a person with no key which /login entry to choose and asks for nothing', async () => {
    // S18: the host with no editor seam is the ONE case that keeps the shipped sentence, and it is
    // written inside the panel as well so it cannot look like nothing happened.
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, azure: 'no key' },
    });
    delete host.ui.setEditorText;
    const { pending, component } = await openTtsSection(host);
    component.handleInput(DOWN);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the no-key notice');

    assert.equal(host.notices[0].text, MESSAGES.no_key('Azure', auth.SERVICES.azure.keyName));
    assert.equal(host.notices[0].text, 'Azure has no key: run /login and choose "Azure speech key".');
    assert.match(host.notices[0].text, /\/login/);
    assert.deepEqual(host.submits, [], 'a host with no input slot submits nothing');
    assert.deepEqual(host.confirms, []);
    assert.deepEqual(host.installs, []);
    assert.deepEqual(host.writes, []);
    // S26: the sentence is the screen's own, once, and no row repeats it.
    assertRefusalStatedOnce(component, host.notices[0].text);

    closePanel(component);
    await pending;
  });
});

// --- T9 (S18): enter on an option with no key opens Pi's own /login for that provider -------------

// Every API option of every section, with the provider id Pi's own `/login` names it by
// (`auth.SERVICES[service].id`): the hand-off is not a pexels-only path.
const LOGIN_CASES = Object.freeze([
  Object.freeze({ section: 0, option: 0, optionId: 'pexels', label: 'Pexels', loginId: 'video-pexels' }),
  Object.freeze({ section: 0, option: 1, optionId: 'pixabay', label: 'Pixabay', loginId: 'video-pixabay' }),
  Object.freeze({ section: 1, option: 1, optionId: 'azure', label: 'Azure', loginId: 'video-azure' }),
  Object.freeze({ section: 1, option: 2, optionId: 'elevenlabs', label: 'ElevenLabs', loginId: 'video-elevenlabs' }),
  Object.freeze({ section: 1, option: 3, optionId: 'google', label: 'Google', loginId: 'video-google' }),
  Object.freeze({ section: 2, option: 0, optionId: 'freesound', label: 'Freesound', loginId: 'video-freesound' }),
]);

describe('enter on an API option with no key opens Pi\'s own /login (S18)', () => {
  test('every API option of every section prefills and submits /login <that provider>, without an error', async () => {
    for (const one of LOGIN_CASES) {
      const host = createHost({
        store: settingsStore({ global: { ...STORED } }),
        states: { ...ALL_READY, [one.optionId]: 'no key' },
      });
      const { pending, component } = await openOption(host, one.section, one.option);

      component.handleInput(ENTER);
      await settle();

      assert.deepEqual(host.editor, [`/login ${one.loginId}`], `${one.optionId}: the exact command Pi runs is in the input slot`);
      assert.deepEqual(host.submits, [true], `${one.optionId}: and it is submitted ONCE, while the slot still holds it`);
      // S26: the row already said `no key` and the person sees the login panel open, so nothing is
      // also written to chat or to the panel.
      assert.deepEqual(host.notices, [], `${one.optionId}: the hand-off notifies nothing`);
      assert.equal(component.render(80).some((line) => line.startsWith(`/login ${one.loginId}`)), false,
        `${one.optionId}: no panel line about the hand-off either`);
      assert.deepEqual(host.confirms, [], one.optionId);
      assert.deepEqual(host.installs, [], one.optionId);
      assert.deepEqual(host.writes, [], one.optionId);
      // The panel closes first: the input slot it hands the command to lives behind it.
      assert.deepEqual(await pending, { ok: true, cancelled: true }, one.optionId);
    }
  });

  test('a host with no input slot keeps the shipped refusal sentence and stays open', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, pexels: 'no key' },
    });
    delete host.ui.setEditorText;
    const { pending, component } = await openOption(host, 0, 0);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the fallback sentence');

    assert.equal(host.notices[0].text, MESSAGES.no_key('Pexels', auth.SERVICES.pexels.keyName));
    assert.equal(host.notices[0].level, 'error');
    assert.deepEqual(host.submits, []);
    let closed = false;
    void pending.then(() => { closed = true; });
    await settle();
    assert.equal(closed, false, 'the panel is still the screen, since nothing opened a login');

    closePanel(component);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('the fallback host walks the same hand-off through its own picks', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY, freesound: 'no key' } });
    delete host.ui.custom;
    host.answers.push('Music · ready · synth · global', 'Freesound · no key', 'Install or configure');

    const result = await runVideoGenerationCommand({ ctx: host.ctx, deps: host.deps });

    assert.deepEqual(result, { ok: true, cancelled: false });
    assert.deepEqual(host.editor, ['/login video-freesound']);
    assert.deepEqual(host.submits, [true]);
  });
});

// --- T6 (S8): the local Wan rows and the refusal that is not a dialog ----------------------------

const VULKAN_REFUSAL = 'Vulkan is not ready on this AMD GPU: the Vulkan loader and the driver are missing; install the Vulkan loader and the driver for this GPU from your distribution, then try again.';

async function openWanRow(host) {
  const opened = await openPicker(host);
  opened.component.handleInput(ENTER);
  for (let step = 0; step < 4; step += 1) opened.component.handleInput(DOWN);
  return opened;
}

describe('a refused confirmation is one error line and asks nothing', () => {
  test('the Wan option\'s Vulkan refusal is shown inside the panel, with no dialog and no install', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, 'wan22-ti2v-5b-q4': 'not installed' },
      confirmation: { mode: 'refused', command: null, lines: [VULKAN_REFUSAL] },
    });
    const { pending, component } = await openWanRow(host);
    assert.ok(rows(component).some((row) => row.startsWith('Wan 2.2 5B · Q4_K_M')),
      'the pool row is on screen with its own label');

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the refusal');

    assert.deepEqual(host.notices, [{ text: VULKAN_REFUSAL, level: 'error' }]);
    assert.deepEqual(host.confirms, [], 'no dialog is opened for a refusal');
    assert.deepEqual(host.installs, [], 'nothing is installed');
    assert.deepEqual(host.writes, [], 'nothing is written');
    // S22: the same sentence is a line under the list, so the panel cannot look like nothing happened;
    // S26: it is stated once and no row or header repeats it.
    assertRefusalStatedOnce(component, VULKAN_REFUSAL);

    closePanel(component);
    await pending;
  });
});

describe('the four local video options route to the Wan installer', () => {
  const refusedGpu = Object.freeze({
    vendor: 'amd',
    name: null,
    vramBytes: null,
    backend: 'cpu',
    vulkan: Object.freeze({ loader: false, driver: false, icd: Object.freeze([]) }),
    devices: Object.freeze([]),
    cuda: 'not offered',
    note: '',
  });

  test('confirmation and install answer the Wan layers, and a section option is unchanged', async () => {
    const installer = createInstaller({
      installRoot: path.join(scratchDir('odd-video-command-wan-'), 'video', 'models'),
      platform: 'linux',
      detect: () => ({ gpu: refusedGpu, binding: { present: false, version: null, prefix: null } }),
    });
    assert.deepEqual(wanCatalog.POOL.map((entry) => entry.id), [
      'wan21-t2v-1.3b-q4', 'wan22-ti2v-5b-q3', 'wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8',
    ]);
    for (const entry of wanCatalog.POOL) {
      const answer = await installer.confirmation(entry.id);
      assert.equal(answer.mode, 'refused', entry.id);
      assert.deepEqual(answer.lines, [VULKAN_REFUSAL], entry.id);
      await assert.rejects(() => installer.install(entry.id, {}), (error) => {
        assert.equal(error.code, 'vulkan_missing');
        assert.equal(error.message, VULKAN_REFUSAL);
        return true;
      });
    }
    assert.equal(await installer.confirmation('pexels'), null, 'a section option still has no pinned download');
    assert.equal(await installer.confirmation('nope'), null, 'and neither has an id the catalog does not ship');
    assert.equal(wanInstall.ENGINE_PHASE.includes('piper'), false, 'the Wan phase never says piper');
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
    assert.equal(rows(component)[1], 'video: pexels · global');
    assert.equal(rows(component)[6], 'Video · ready');
    assert.equal(rows(component)[8], 'Music · ready');
    component.render(120);
    component.handleInput(DOWN);
    component.handleInput(UP);
    component.handleInput(ENTER);
    closePanel(component);
    await pending;
    assert.equal(host.writes.length, 4);
  });
});

describe('a host without the overlay seam', () => {
  test('walks section, option and action through ui.select with the same rules', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    delete host.ui.custom;
    host.answers.push(
      'Text to speech · ready · piper · global',
      'Piper · ready',
      'Set as global default',
    );

    const result = await runVideoGenerationCommand({ ctx: host.ctx, deps: host.deps });

    assert.deepEqual(result, { ok: true, cancelled: false });
    assert.equal(host.mounts.length, 0);
    assert.equal(host.selects.length, 3);
    // S21: a host with no header row gets the same facts in its lines — the saved default and the
    // document it lives in — so the scope is never invisible.
    assert.deepEqual(host.selects[0].options, [
      'Video · ready · pexels · global',
      'Text to speech · ready · piper · global',
      'Music · ready · synth · global',
      'Engine · ready · ffmpeg · global',
      'Cancel',
    ]);
    assert.deepEqual(host.selects[1].options, [
      'Piper · ready',
      'Azure · ready',
      'ElevenLabs · ready',
      'Google · unconfigured',
      'Cancel',
    ]);
    assert.equal(host.selects[1].title, 'video-generation · Text to speech · piper · global',
      'the section header rides the prompt of the option step');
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
    // S20: one shared confirmation, every file named once, the licence and each digest policy
    // stated once.
    for (const voice of piperCatalog.CATALOG.voices) {
      for (const file of voice.files) {
        assert.ok(answer.lines.some((line) => line.includes(file.name)), `and every voice file the install will fetch is named: ${file.name}`);
      }
    }
    const detail = answer.lines.join('\n');
    assert.ok(detail.includes(row.asset), `names the asset: ${detail}`);
    assert.ok(detail.includes(row.sizeBytes.toLocaleString('en-US')), `states the exact bytes: ${detail}`);
    assert.ok(detail.includes(row.licence), `states the licence: ${detail}`);
    if (row.digestSource === 'measured') assert.ok(/measured/i.test(detail) && detail.includes(row.measuredOn), `states the measured provenance: ${detail}`);
    assert.ok(answer.lines.length <= 12, `the Piper case states ${answer.lines.length} lines`);
    assert.equal(new Set(answer.lines).size, answer.lines.length);
    assert.equal(await deps.installer.confirmation('pexels'), null, 'a section option the catalog does not ship answers nothing');
  });

  test('a refusal that names its own cause reaches the person instead of the generic sentence', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { lines: ['Download: 26 MB', 'Licence: MIT'] },
      install: async () => {
        const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
        throw new WorkspaceError('c_library_unsupported', 'The piper binary needs a glibc system; this one uses musl, so nothing was installed.');
      },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the refusal');
    assert.equal(host.notices[0].level, 'error');
    assert.equal(host.notices[0].text, 'The piper binary needs a glibc system; this one uses musl, so nothing was installed.');
    assertRefusalStatedOnce(component, host.notices[0].text);
    closePanel(component);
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
    assertRefusalStatedOnce(component, host.notices[0].text);
    closePanel(component);
    await pending;
  });
});

// --- the engine-aware install action ---------------------------------------------------------

// The voice rows of a voice-only install: the ONE shared confirmation over every voice file, with
// each voice's own licence (S20).
function voiceLines(catalog) {
  const files = [];
  for (const voice of catalog.voices) {
    for (const file of voice.files) {
      files.push({
        name: file.name,
        bytes: file.sizeBytes,
        licence: voice.licence,
        digestSource: file.digestSource,
        measuredOn: file.measuredOn,
      });
    }
  }
  return sharedConfirmationLines({ files });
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
    // S20: ONE shared confirmation names the seven files, states the licence and each digest policy
    // once, and fits twelve lines.
    const names = [
      row.asset,
      ...piperCatalog.CATALOG.voices.flatMap((voice) => voice.files.map((file) => file.name)),
    ];
    for (const name of names) assert.ok(confirmation.lines.some((line) => line.includes(name)), name);
    assert.ok(confirmation.lines.length <= 12, `the confirmation states ${confirmation.lines.length} lines`);
    assert.equal(new Set(confirmation.lines).size, confirmation.lines.length);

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
    // S22: the refusal is a line inside the panel too, so it cannot look like nothing happened;
    // S26: stated once, with no row or header repeating it.
    assertRefusalStatedOnce(component, host.notices[0].text);
    closePanel(component);
    await pending;
  });

  test('says nothing when only the engine is already there: the confirmation listed every voice file', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed' },
      confirmation: { mode: 'voices', lines: ['Download: voice.onnx, 1 byte', 'Licence: MIT'] },
    });
    const { pending, component } = await openTtsSection(host);
    component.handleInput(ENTER);
    await waitFor(() => host.installs.length === 1, 'the voices-only install');

    // S26: the dialog already named the files and the overlay shows the run, so nothing is repeated.
    assert.deepEqual(host.notices, [], 'the voices install notifies nothing');
    assert.equal(host.confirms[0].detail, 'Download: voice.onnx, 1 byte\nLicence: MIT');
    closePanel(component);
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
    await waitFor(() => voices.length === piperCatalog.CATALOG.voices.length, 'the engine install');
    await settle();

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
    assert.deepEqual(host.notices, [], 'S26: a successful install notifies nothing');

    // The engine install has no byte total: its overlay is the phase and the command, never a bar.
    assert.equal(host.mounts.length, 2, 'the progress overlay mounts over the picker');
    assert.deepEqual(host.mounts[1].component.render(80), [
      'Installing the piper engine',
      'uv tool install --index-url https://pypi.org/simple piper-tts',
      'esc cancel',
    ]);

    closePanel(component);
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
    assert.equal(rowStartingWith(component, 'Piper'), 'Piper · not installed');

    closePanel(component);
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

  test('follows the installer progress and closes without a chat line', async () => {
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
    await waitFor(() => host.installs.length === 1, 'the install');
    await settle();

    assert.deepEqual(host.notices, [], 'S26: the row says it is installed');
    assert.equal(host.mounts.length, 2);
    assert.deepEqual(host.mounts[1].component.render(80), [
      'Downloading Piper · archive.tar.gz',
      '██████████░░░░░░░░░░ 50%',
      '5 B of 10 B',
      'esc cancel',
    ]);

    closePanel(component);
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
    assert.equal(rowStartingWith(component, 'Piper'), 'Piper · not installed');

    closePanel(component);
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

    closePanel(component);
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

    closePanel(component);
    await pending;
  });
});

// --- what the confirmation promises and what the install does ---------------------------------

// The independent verifier of this change found three ways the confirmation could differ from the run
// it authorizes. Each one is a test here, because a sentence that promises less than the code does is
// a consent the person never gave.
describe('the confirmation covers every download it authorizes', () => {
  const piperCatalog = require('../../lib/video-generation/piper/catalog.ts');
  const piperInstall = require('../../lib/video-generation/piper/install.ts');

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
    assert.ok(lines.some((line) => line.includes('114,199,011 bytes')), 'and so is its exact size');
  });
});

// --- S14: the panel opens at once, answers its keys and looks like its sibling -----------------

// The sibling framed panel's palette, as a person's terminal receives it: a role paints an escape
// sequence, and the `selectedBg` band is the one marker that tells a focused row apart.
const BAND = '\u001b[48;5;240m';
const stripAnsi = (line) => line.replace(/\u001b\[[0-9;]*m/g, '');
const ANSI_THEME = Object.freeze({
  fg: (_role, text) => `\u001b[38;5;1m${text}\u001b[0m`,
  bg: (_role, text) => `${BAND}${text}\u001b[0m`,
  bold: (text) => `\u001b[1m${text}\u001b[0m`,
});
const TAGGING_THEME = Object.freeze({
  fg: (role, text) => `«${role}»${text}`,
  bg: (role, text) => `«${role}»${text}`,
  bold: (text) => `*${text}*`,
});

describe('the panel opens before any answer arrives', () => {
  test('a probe that never resolves still paints a first frame whose rows read checking…', async () => {
    const asked = [];
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      probe: (optionId) => {
        asked.push(optionId);
        return new Promise(() => {});
      },
    });
    const { pending, component } = await mountPicker(host);

    const lines = rows(component);
    assert.match(lines[0], /^╭─ Video generation · 4 sections/);
    assert.equal(lines[1], 'video: pexels · global');
    assert.equal(lines[6], 'Video · checking…');
    assert.equal(lines[7], 'Text to speech · checking…');
    assert.equal(lines[8], 'Music · ready', 'the always-ready option answers without a probe');
    assert.equal(lines[9], 'Engine · checking…');
    // The pass is scheduled by the frame above, so it is one tick away — never earlier.
    await settle();
    assert.deepEqual(
      asked,
      ['pexels', 'pixabay', 'wan21-t2v-1.3b-q4', 'wan22-ti2v-5b-q3', 'wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8',
        'piper', 'azure', 'elevenlabs', 'google', 'freesound', 'ffmpeg', 'hyperframes'],
      'every option is asked at once, before the first one answers',
    );
    assert.deepEqual(host.writes, [], 'nothing is written while an answer is still out');

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('a key works while a probe is pending: an arrow moves the cursor and esc closes', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      probe: () => new Promise(() => {}),
    });
    const { pending, component } = await mountPicker(host);

    component.handleInput(DOWN);
    component.handleInput(ENTER);
    assert.match(rows(component)[0], /^╭─ Video generation · Text to speech/);

    component.handleInput(ESCAPE);
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/, 'esc goes back while a probe is pending');
    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });
});

describe('the frame', () => {
  test('opens with the painted title and closes with the bottom rule', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    const { pending, component } = await openPicker(host);

    const lines = component.render(80);
    assert.match(lines[0], /^╭─ Video generation · 4 sections/);
    assert.match(lines[0], /esc ─╮$/);
    assert.match(lines[lines.length - 1], /^╰/);
    assert.match(lines[lines.length - 1], /╯$/);
    assert.equal(lines[lines.length - 2].startsWith('│'), true, 'the legend sits inside the frame');
    assert.equal(component.render(80)[0].length, 80, 'every line is exactly the width it was given');

    closePanel(component);
    await pending;
  });

  test('exactly one row carries the focus band and the ▸ mark', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      theme: ANSI_THEME,
    });
    const { pending, component } = await openPicker(host);

    for (const width of [80, 120]) {
      const lines = component.render(width);
      const banded = lines.filter((line) => line.includes(BAND));
      const marked = lines.filter((line) => line.includes('▸'));
      assert.equal(banded.length, 1, `one banded row at ${width}`);
      assert.equal(marked.length, 1, `one marked row at ${width}`);
      assert.equal(banded[0], marked[0], 'the band and the mark are on the same row');
      assert.match(stripAnsi(banded[0]), /▸ Video · ready/);
    }

    component.handleInput(DOWN);
    const moved = component.render(80).filter((line) => line.includes(BAND));
    assert.equal(moved.length, 1);
    assert.match(stripAnsi(moved[0]), /▸ Text to speech · ready/);

    closePanel(component);
    await pending;
  });

  test('every line fits 80 and 120 columns, and a narrow terminal gets one enlargement line', async () => {
    // Two pickers, because a screen is left by closing the panel: `esc` closes from either screen.
    for (const width of [80, 120]) {
      const host = createHost({
        store: settingsStore({ global: { ...STORED } }),
        states: { ...ALL_READY },
        theme: ANSI_THEME,
      });
      const { pending, component } = await openPicker(host);

      const sections = component.render(width);
      assert.ok(sections.length > 0);
      for (const line of sections) assert.equal(stripAnsi(line).length, width, `sections at ${width}`);

      component.handleInput(ENTER);
      const options = component.render(width);
      assert.ok(options.some((line) => stripAnsi(line).includes('Video generation · Video')));
      for (const line of options) assert.equal(stripAnsi(line).length, width, `options at ${width}`);

      component.handleInput(ESCAPE);
      component.handleInput(ESCAPE);
      await pending;
    }

    // Below the minimum width: the ONE line its sibling draws, still exactly as wide.
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    const { pending, component } = await openPicker(host);
    const narrow = component.render(10);
    assert.equal(narrow.length, 1);
    assert.equal(narrow[0].length, 10);
    assert.match(narrow[0], /^Video gen…/);

    closePanel(component);
    await pending;
  });

  test('a host too short for the list draws one enlargement line, and a short one keeps the cursor visible', async () => {
    const tiny = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      terminalRows: 4,
    });
    const tinyPicker = await openPicker(tiny);
    const lines = tinyPicker.component.render(80);
    assert.deepEqual(lines, ['Video generation — enlarge the terminal'.padEnd(80)]);
    tinyPicker.component.handleInput(ESCAPE);
    await tinyPicker.pending;

    // With four header lines above the list, a short host shows the frame it can: the cursor row and
    // the count of the rows it had to leave out.
    const short = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      terminalRows: 12,
    });
    const shortPicker = await openPicker(short);
    shortPicker.component.handleInput(DOWN);
    shortPicker.component.handleInput(DOWN);
    shortPicker.component.handleInput(DOWN);
    const frame = shortPicker.component.render(80);
    assert.ok(frame.length <= 12, `never taller than the host: ${frame.length}`);
    assert.ok(frame.some((line) => line.includes('▸ Engine · ready')), 'the cursor row is drawn');
    assert.ok(frame.some((line) => /↑ \d+ more/.test(line)), 'and the hidden rows are counted');
    shortPicker.component.handleInput(ESCAPE);
    await shortPicker.pending;
  });

  test('the state words are painted by role, and a hostile theme degrades to plain text', async () => {
    const tagged = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, piper: 'not installed', azure: 'no key' },
      theme: TAGGING_THEME,
    });
    const marked = await openPicker(tagged);
    const frame = marked.component.render(80).join('\n');
    assert.match(frame, /«customMessageLabel»Video generation · 4 sections/, 'the title role');
    assert.match(frame, /«accent»esc/, 'the key hint role');
    assert.match(frame, /«border»│/, 'the frame role');
    assert.match(frame, /«success»ready/, 'a ready state');
    assert.match(frame, /«value»Text to speech/, 'an ordinary row');

    marked.component.handleInput(DOWN);
    marked.component.handleInput(ENTER);
    marked.component.handleInput(DOWN);
    marked.component.handleInput(DOWN);
    const optionFrame = marked.component.render(80).join('\n');
    assert.match(optionFrame, /«dim»not installed/, 'the dim state');
    assert.match(optionFrame, /«warning»no key/, 'the warning state');
    assert.match(optionFrame, /«label»tts: «value»piper«label» · «label»global/, 'the header states the saved value and its scope');
    closePanel(marked.component);
    await marked.pending;

    for (const theme of [null, { fg: () => { throw new Error('boom'); }, bg: () => { throw new Error('boom'); }, bold: () => { throw new Error('boom'); } }]) {
      const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY }, theme });
      const opened = await openPicker(host);
      const lines = opened.component.render(80);
      assert.match(lines[0], /^╭─ Video generation · 4 sections/);
      for (const line of lines) assert.equal(line.length, 80, 'a plain line, still exactly as wide');
      opened.component.handleInput(ESCAPE);
      await opened.pending;
    }
  });
});

describe('the keys', () => {
  test('a host binding drives the panel, and the raw bytes still work beside it', async () => {
    // Bindings that are NOT the raw sequences: only `keybindings.matches` can answer these.
    const bindings = {
      'tui.select.up': ['U'],
      'tui.select.down': ['D'],
      'tui.select.confirm': ['C'],
      'tui.select.cancel': ['Q'],
    };
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      keybindings: { matches: (data, name) => (bindings[name] ?? []).includes(data) },
    });
    const { pending, component } = await openPicker(host);

    component.handleInput('D');
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')));
    component.handleInput('C');
    assert.match(rows(component)[0], /^╭─ Video generation · Text to speech/);

    // `d` and `s` are this command's own letters and have no binding: they answer raw.
    component.handleInput('D');
    component.handleInput('d');
    await waitFor(() => host.writes.length === 1, 'the global write');
    assert.deepEqual(host.writes[0], { document: 'global', key: 'tts', value: 'azure' });
    await settle();
    component.handleInput('s');
    await waitFor(() => host.writes.length === 2, 'the project write');
    assert.deepEqual(host.writes[1], { document: 'project', key: 'tts', value: 'azure' });
    await settle();

    component.handleInput('U');
    assert.ok(component.render(80).some((line) => line.includes('▸ Piper')));
    // S19: the first Q goes back to the section list, the second closes the panel.
    component.handleInput('Q');
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/);
    component.handleInput('Q');
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('the raw fallbacks drive every key, including the application-cursor arrows', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    const { pending, component } = await openPicker(host);

    component.handleInput('\u001bOB');
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')), '↓ as \\u001bOB');
    component.handleInput('\u001bOA');
    assert.ok(component.render(80).some((line) => line.includes('▸ Video ·')), '↑ as \\u001bOA');
    component.handleInput('j');
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')), 'j moves down');
    component.handleInput('k');
    component.handleInput('\n');
    assert.match(rows(component)[0], /^╭─ Video generation · Video/, 'enter as \\n');
    component.handleInput('\r');
    await settle();
    // S26: the row says ready and the footer lists d and s, so the key says nothing.
    assert.deepEqual(host.notices, [], 'a ready row notifies nothing');

    component.handleInput('\u0003');
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/, 'ctrl+c goes back from the options');
    component.handleInput('\u0003');
    assert.deepEqual(await pending, { ok: true, cancelled: true }, 'ctrl+c closes from the section list');
  });

  test('a throwing keybindings manager leaves the panel drivable', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      keybindings: { matches: () => { throw new Error('boom'); } },
    });
    const { pending, component } = await openPicker(host);

    component.handleInput(DOWN);
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')));
    component.handleInput(UP);
    component.handleInput(ENTER);
    assert.match(rows(component)[0], /^╭─ Video generation · Video/);
    component.handleInput(ESCAPE);
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/, 'esc went back, not out');
    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('a key release is dropped instead of acting twice', async () => {
    // A manager that does NOT tell a release from a press: only the panel's own rule keeps a key
    // from acting twice when a terminal reports both.
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      keybindings: { matches: (data, name) => name === 'tui.select.down' && data.includes('B') },
    });
    const { pending, component } = await openPicker(host);

    component.handleInput('\u001b[1;1:3B');
    assert.ok(component.render(80).some((line) => line.includes('▸ Video ·')), 'the release did nothing');
    component.handleInput('\u001b[B');
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')), 'the press moved it');

    closePanel(component);
    await pending;
  });
});

describe('the first run, after the pass settles', () => {
  test('writes the first ready option once per section, and nothing for a section with none', async () => {
    const resolvers = new Map();
    const host = createHost({
      store: settingsStore({ global: { video: 'pexels' }, project: {} }),
      probe: (optionId) => new Promise((resolve) => resolvers.set(optionId, resolve)),
    });
    const { pending, component } = await mountPicker(host);

    assert.deepEqual(host.writes, [], 'nothing is written while an answer is still out');
    assert.equal(rows(component)[6], 'Video · checking…');
    // The pass starts from the frame just drawn, so its probes are one tick away.
    await settle();

    const answers = {
      pexels: 'ready',
      pixabay: 'ready',
      piper: 'no key',
      azure: 'no key',
      elevenlabs: 'no key',
      freesound: 'no key',
      ffmpeg: 'ready',
      hyperframes: 'not installed',
    };
    for (const [optionId, resolve] of resolvers) resolve(answers[optionId]);
    await waitFor(() => host.writes.length === 2, 'the first-run writes');

    assert.deepEqual(host.writes, [
      { document: 'global', key: 'music', value: 'synth' },
      { document: 'global', key: 'engine', value: 'ffmpeg' },
    ], 'one write per ready section with no stored choice, none for the stored video section and none for the tts section that has nothing ready');

    // A later paint, and a key that repaints, write nothing again.
    component.render(120);
    component.handleInput(DOWN);
    component.handleInput(UP);
    await settle();
    assert.equal(host.writes.length, 2);
    assert.equal(rows(component)[6], 'Video · ready');

    closePanel(component);
    await pending;
  });

  test('a rejecting writeSetting leaves the panel open with ONE fixed sentence', async () => {
    const host = createHost({
      store: settingsStore({ global: {}, project: {} }),
      states: { ...ALL_READY },
      writeSetting: async () => { throw new Error('EACCES: /home/person/.pi/settings.json'); },
    });
    const { pending, component } = await openPicker(host);

    await waitFor(() => host.notices.length === 1, 'the fixed sentence');
    await settle();
    assert.deepEqual(host.notices, [{ text: MESSAGES.first_run_write_failed, level: 'error' }]);
    assert.doesNotMatch(host.notices[0].text, /EACCES|settings\.json|home/);

    let closed = false;
    void pending.then(() => { closed = true; });
    await settle();
    assert.equal(closed, false, 'the panel stayed open');
    component.handleInput(DOWN);
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')));

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });
});

// --- five defects the independent review found in the panel -----------------------------------

describe('the probe pass starts on the first frame, not at mount', () => {
  test('a host that has not painted asks nothing, and the first render draws the frame and starts the pass', async () => {
    const asked = [];
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      probe: (optionId) => {
        asked.push(optionId);
        return Promise.resolve(ALL_READY[optionId] ?? 'unconfigured');
      },
    });
    const { pending, component } = await mountPicker(host);
    await settle();
    assert.deepEqual(asked, [], 'a probe may spawn nothing before the host paints its first frame');

    // The first frame is drawn from the settings read alone, and only then does the pass begin.
    const lines = rows(component);
    assert.match(lines[0], /^╭─ Video generation · 4 sections/, 'the frame is drawn');
    assert.equal(lines[6], 'Video · checking…', 'with the rows that are not answered yet');
    await settle();
    assert.deepEqual(asked, [
      'pexels', 'pixabay', 'wan21-t2v-1.3b-q4', 'wan22-ti2v-5b-q3', 'wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8',
        'piper', 'azure', 'elevenlabs', 'google', 'freesound', 'ffmpeg', 'hyperframes',
    ], 'the probes start after the frame');
    assert.equal(rows(component)[6], 'Video · ready');

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });

    // A component that is never rendered starts nothing, writes nothing and answers esc.
    const neverAsked = [];
    const unrendered = createHost({
      store: settingsStore({ global: {}, project: {} }),
      probe: (optionId) => {
        neverAsked.push(optionId);
        return Promise.resolve('ready');
      },
    });
    const second = await mountPicker(unrendered);
    await settle();
    assert.deepEqual(neverAsked, [], 'no frame, no probe');
    assert.deepEqual(unrendered.writes, [], 'and no first-run write');
    second.component.handleInput(ESCAPE);
    assert.deepEqual(await second.pending, { ok: true, cancelled: true });
  });
});

describe('an install re-probes only the option it installed', () => {
  test('one probe, and a probe that never answers leaves the keys working', async () => {
    const asked = [];
    const states = { ...ALL_READY, piper: 'not installed' };
    let hang = false;
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      probe: (optionId) => {
        asked.push(optionId);
        return hang ? new Promise(() => {}) : Promise.resolve(states[optionId] ?? 'unconfigured');
      },
      confirmation: { lines: ['Download: 12 MB', 'Licence: MIT'] },
    });
    const { pending, component } = await openTtsSection(host);
    assert.deepEqual(asked, [
      'pexels', 'pixabay', 'wan21-t2v-1.3b-q4', 'wan22-ti2v-5b-q3', 'wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8',
        'piper', 'azure', 'elevenlabs', 'google', 'freesound', 'ffmpeg', 'hyperframes',
    ], 'the opening pass asks every option');
    asked.length = 0;
    hang = true;

    component.handleInput(ENTER);
    await waitFor(() => host.installs.length === 1, 'the install');
    await settle();
    assert.deepEqual(host.notices, [], 'S26: the row says it is installed, so chat does not');
    assert.deepEqual(asked, ['piper'], 'the re-probe asks the installed option and nothing else');

    // The re-probe is nobody's wait: a key acts while it is still out.
    component.handleInput(DOWN);
    assert.ok(component.render(80).some((line) => line.includes('▸ Azure')), 'a key still acts');
    closePanel(component);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });
});

describe('an injected binding always beats a raw fallback', () => {
  test('confirm remapped to k wins over k-as-up, and a raw k still moves up when the manager is silent', async () => {
    const remapped = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      keybindings: { matches: (data, name) => name === 'tui.select.confirm' && data === 'k' },
    });
    const first = await openPicker(remapped);
    first.component.handleInput('k');
    assert.match(rows(first.component)[0], /^╭─ Video generation · Video/,
      'k opened the focused section instead of moving the cursor');
    closePanel(first.component);
    await first.pending;

    const silent = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      keybindings: { matches: () => false },
    });
    const second = await openPicker(silent);
    second.component.handleInput('k');
    assert.match(rows(second.component)[0], /^╭─ Video generation · 4 sections/, 'still on the section screen');
    assert.ok(second.component.render(80).some((line) => line.includes('▸ Engine · ready')),
      'the raw k is still up');
    second.component.handleInput(ESCAPE);
    await second.pending;
  });
});

describe('esc closes the panel even while an action is in flight', () => {
  test('closes while a d write is pending, and the write still reports its own outcome', async () => {
    let release = null;
    const written = [];
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      writeSetting: (entry) => new Promise((resolve) => {
        written.push(entry);
        release = () => resolve({ ...entry, path: '/nowhere' });
      }),
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput('d');
    await waitFor(() => typeof release === 'function', 'the pending write');
    assert.deepEqual(written, [{ document: 'global', key: 'tts', value: 'piper' }]);

    let settled = null;
    void pending.then((value) => { settled = value; });
    component.handleInput(ESCAPE);
    await settle();
    assert.equal(settled, null, 'esc goes back one level first, even while the write is in flight');
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/);
    component.handleInput(ESCAPE);
    await waitFor(() => settled !== null, 'the panel to close while the write is still out');
    assert.deepEqual(settled, { ok: true, cancelled: true }, 'the footer said esc closes, and it did');

    release();
    await settle();
    // S26: the header carried the saved value on screen, so the save is not also a chat line.
    assert.deepEqual(host.notices, [], 'the write states nothing in chat');
    assert.doesNotThrow(() => component.render(80), 'a repaint of the closed panel throws nothing');
  });
});

describe('an honest sentence for a first-run write that failed part way', () => {
  test('a first section saved and a second refused reads its own sentence, which claims no false nothing', async () => {
    const saved = [];
    const host = createHost({
      store: settingsStore({ global: {}, project: {} }),
      states: { ...ALL_READY },
      writeSetting: async (entry) => {
        if (entry.key === 'tts') throw new Error('EACCES: /home/person/.pi/settings.json');
        saved.push(entry);
        host.store.write(entry);
        return { ...entry, path: '/nowhere' };
      },
    });
    const { pending, component } = await openPicker(host);

    await waitFor(() => host.notices.length === 1, 'the first-run sentence');
    assert.deepEqual(saved, [{ document: 'global', key: 'video', value: 'pexels' }],
      'the video section was stored before the tts write refused');
    assert.equal(host.notices[0].text, MESSAGES.first_run_write_failed);
    assert.equal(host.notices[0].level, 'error');
    assert.doesNotMatch(host.notices[0].text, /nothing was changed|nothing has changed|nothing was written/i,
      'a default was written before the refusal');
    assert.match(host.notices[0].text, /may already have a default stored/);
    assert.doesNotMatch(host.notices[0].text, /EACCES|settings\.json|home/);

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });
});

describe('the d and s write keeps its own sentence', () => {
  test('a failed default write still reads that nothing was changed, because nothing was', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      writeSetting: async () => { throw new Error('EIO: /home/person/.pi/settings.json'); },
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput('d');
    await waitFor(() => host.notices.length === 1, 'the write refusal');
    assert.equal(host.notices[0].text, MESSAGES.write_failed);
    assert.equal(host.notices[0].text, 'The default could not be saved; nothing was changed.');
    assert.doesNotMatch(host.notices[0].text, /EIO|settings\.json|home/);

    closePanel(component);
    await pending;
  });
});

// --- T9 (S19): esc goes back one level, and the footer says which --------------------------------

describe('esc returns one level, and only the first level closes (S19)', () => {
  test('esc in a section returns to the section list and keeps the panel open, with the footer saying so', async () => {
    const host = createHost({ store: settingsStore({ global: { ...STORED } }), states: { ...ALL_READY } });
    const { pending, component } = await openTtsSection(host);

    assert.equal(rows(component).some((row) => row.endsWith('· esc back')), true, 'the option level says back');
    assert.equal(rows(component).some((row) => row.includes('esc close')), false);

    let closed = false;
    void pending.then(() => { closed = true; });
    component.handleInput(ESCAPE);
    await settle();

    assert.equal(closed, false, 'the first esc did not close the panel');
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/);
    assert.equal(rows(component).some((row) => row.endsWith('· esc close')), true, 'the first level says close');
    assert.equal(rows(component).some((row) => row.includes('esc back')), false);
    assert.ok(component.render(80).some((line) => line.includes('▸ Text to speech')),
      'the cursor comes back to the section it left');

    component.handleInput(ESCAPE);
    assert.deepEqual(await pending, { ok: true, cancelled: true });
  });

  test('the back key is the binding the host supplies, not a hardcoded escape', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      keybindings: { matches: (data, name) => name === 'tui.select.cancel' && data === 'Q' },
    });
    const { pending, component } = await openTtsSection(host);

    component.handleInput('Q');
    assert.match(rows(component)[0], /^╭─ Video generation · 4 sections/, 'the bound key went back');
    component.handleInput('Q');
    assert.deepEqual(await pending, { ok: true, cancelled: true }, 'and closed from the first level');
  });
});

// --- T9 (S21): the saved defaults ride above the list, with the document they come from ----------

describe('the saved defaults are header lines above the lists (S21)', () => {
  const SAVED = Object.freeze(['video: pexels · global', 'tts: piper · global', 'music: synth · global', 'engine: ffmpeg · global']);

  test('nothing saved reads not chosen, and the list below carries the section names only', async () => {
    // A probe that never answers is a section with no default yet: `preflight` has written nothing.
    const host = createHost({ store: settingsStore({ global: {}, project: {} }), probe: () => new Promise(() => {}) });
    const { pending, component } = await openPicker(host);

    assert.deepEqual(rows(component).slice(1, 5), [
      'video: not chosen', 'tts: not chosen', 'music: not chosen', 'engine: not chosen',
    ]);
    assert.deepEqual(rows(component).slice(6, 10), ['Video', 'Text to speech', 'Music', 'Engine']);
    assert.deepEqual(host.writes, [], 'nothing is written before an answer arrives');

    component.handleInput(ESCAPE);
    await pending;
  });

  test('global only, project only, and both with the project winning', async () => {
    const cases = [
      {
        store: settingsStore({ global: { ...STORED } }),
        header: SAVED,
      },
      {
        store: settingsStore({ global: {}, project: { ...STORED } }),
        header: ['video: pexels · project', 'tts: piper · project', 'music: synth · project', 'engine: ffmpeg · project'],
      },
      {
        store: settingsStore({
          global: { video: 'pixabay', tts: 'piper', music: 'synth', engine: 'ffmpeg' },
          project: { video: 'pexels' },
        }),
        header: ['video: pexels · project', 'tts: piper · global', 'music: synth · global', 'engine: ffmpeg · global'],
      },
    ];
    for (const one of cases) {
      const host = createHost({ store: one.store, states: { ...ALL_READY } });
      const { pending, component } = await openPicker(host);
      assert.deepEqual(rows(component).slice(1, 5), one.header);
      component.handleInput(ESCAPE);
      await pending;
    }
  });

  test('inside a section the header states that section, and no row carries a bracket default', async () => {
    const host = createHost({
      store: settingsStore({
        global: { video: 'pexels', tts: 'azure', music: 'synth', engine: 'ffmpeg' },
        project: { tts: 'elevenlabs' },
      }),
      states: { ...ALL_READY },
    });
    const { pending, component } = await openTtsSection(host);
    const frame = rows(component).join('\n');

    assert.equal(rows(component)[1], 'tts: elevenlabs · project');
    assert.equal(frame.includes('['), false, 'no row carries a default mark any more');
    assert.equal(rows(component).some((row) => row === 'ElevenLabs · ready'), true);
    assert.equal(rows(component).some((row) => row === 'Azure · ready'), true);

    closePanel(component);
    await pending;
  });
});

// --- T9 (S22): HyperFrames installs after a confirmation, and every refusal is a panel line ------

describe('enter on HyperFrames installs it behind a confirmation (S22)', () => {
  const HYPERFRAMES_COMMAND = 'npx --yes hyperframes@0.7.17 doctor --json';
  const HYPERFRAMES_ARGV = Object.freeze(['--yes', 'hyperframes@0.7.17', 'doctor', '--json']);

  function hyperframesInstaller({ runs, status = 0 }) {
    return createInstaller({
      installRoot: path.join(scratchDir('odd-video-command-hyperframes-'), 'video', 'models'),
      platform: 'linux',
      catalog: piperCatalog.CATALOG,
      resolveEngine: async () => null,
      run: async (bin, argv, options) => {
        runs.push({ bin, argv, timeoutMs: options === undefined ? undefined : options.timeoutMs });
        return { status, stdout: '', stderr: '', error: null };
      },
      installBinary: async () => { throw new Error('nothing may be downloaded'); },
      installVoice: async () => { throw new Error('nothing may be downloaded'); },
    });
  }

  async function openHyperframes(host) {
    const opened = await openPicker(host);
    opened.component.handleInput(DOWN);
    opened.component.handleInput(DOWN);
    opened.component.handleInput(DOWN);
    opened.component.handleInput(ENTER);
    opened.component.handleInput(DOWN);
    return opened;
  }

  test('the dialog names the exact command and a yes runs that argv and re-probes one row', async () => {
    const runs = [];
    const asked = [];
    const states = { ...ALL_READY, hyperframes: 'not installed' };
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      probe: (optionId) => { asked.push(optionId); return Promise.resolve(states[optionId] ?? 'unconfigured'); },
    });
    host.deps.installer = hyperframesInstaller({ runs });
    const { pending, component } = await openHyperframes(host);
    assert.equal(rowStartingWith(component, 'HyperFrames'), 'HyperFrames · not installed', 'the row is not installed');
    asked.length = 0;

    component.handleInput(ENTER);
    await waitFor(() => runs.length === 1, 'the install');
    await settle();

    assert.equal(host.confirms.length, 1);
    assert.equal(host.confirms[0].title, 'Install HyperFrames?');
    const detail = host.confirms[0].detail;
    for (const fact of ['hyperframes@0.7.17', HYPERFRAMES_COMMAND, 'npm registry', 'Node 22', 'ffmpeg', 'npx cache']) {
      assert.ok(detail.includes(fact), `the dialog states ${fact}: ${detail}`);
    }
    assert.deepEqual(runs, [{ bin: 'npx', argv: [...HYPERFRAMES_ARGV], timeoutMs: 600000 }],
      'the dialog authorizes exactly the argv that runs');
    assert.deepEqual(asked, ['hyperframes'], 'only the row that was installed is probed again');
    assert.deepEqual(host.notices, [], 'S26: the row says it is installed');
    assert.equal(host.mounts.length, 2, 'the progress overlay mounts over the picker');
    assert.deepEqual(host.mounts[1].component.render(80), ['Installing HyperFrames', HYPERFRAMES_COMMAND, 'esc cancel']);
    assert.deepEqual(host.writes, [], 'an install is not a default');

    closePanel(component);
    await pending;
  });

  test('a declined dialog runs nothing and leaves the row as it was', async () => {
    const runs = [];
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, hyperframes: 'not installed' },
      confirmAnswer: false,
    });
    host.deps.installer = hyperframesInstaller({ runs });
    const { pending, component } = await openHyperframes(host);

    component.handleInput(ENTER);
    await waitFor(() => host.confirms.length === 1, 'the declined dialog');
    await settle();

    assert.deepEqual(runs, [], 'nothing ran');
    assert.deepEqual(host.notices, []);
    assert.equal(rowStartingWith(component, 'HyperFrames'), 'HyperFrames · not installed');

    closePanel(component);
    await pending;
  });

  test('a failed install is a notification AND a line inside the panel', async () => {
    const runs = [];
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, hyperframes: 'not installed' },
    });
    host.deps.installer = hyperframesInstaller({ runs, status: 1 });
    const { pending, component } = await openHyperframes(host);

    component.handleInput(ENTER);
    await waitFor(() => host.notices.length === 1, 'the failure');

    assert.equal(host.notices[0].text, MESSAGES.install_failed('HyperFrames'));
    assert.equal(host.notices[0].level, 'error');
    assert.equal(runs.length, 1, 'the command ran once and is not retried');
    assert.ok(frameLines(component, 200).includes(MESSAGES.install_failed('HyperFrames')),
      'the same sentence is under the list, so it cannot look like nothing happened');

    closePanel(component);
    await pending;
  });
});

// --- T9 (S9): the pool rows and the one read-only GPU line ---------------------------------------

describe('the pool rows and the GPU line (S9)', () => {
  test('the section header states the detected GPU once, and only after it answered', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      gpu: () => GPU,
    });
    const { pending, component } = await mountPicker(host);

    assert.equal(rows(component).some((row) => row.startsWith('gpu:')), false, 'nothing is read before the first frame');
    component.render(80);
    await settle();

    assert.equal(rows(component)[5], 'gpu: AMD Radeon RX 9060 XT · 15.9 GiB · Vulkan');
    assert.equal(rows(component).filter((row) => row.startsWith('gpu:')).length, 1, 'one line, not one per row');

    component.handleInput(ESCAPE);
    await pending;
  });

  test('the GPU line arrives while every probe is still out', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      probe: () => new Promise(() => {}),
      gpu: () => GPU,
    });
    const { pending, component } = await mountPicker(host);
    component.render(80);
    await settle();

    assert.equal(rows(component)[5], 'gpu: AMD Radeon RX 9060 XT · 15.9 GiB · Vulkan');
    assert.equal(rows(component)[7], 'Video · checking…', 'the probes are still out');

    component.handleInput(ESCAPE);
    await pending;
  });

  test('a pool row states its label, its size and its fit beside its state', async () => {
    const host = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY, 'wan22-ti2v-5b-q8': 'not installed' },
      gpu: () => GPU,
    });
    const opened = await openPicker(host);
    opened.component.handleInput(ENTER);
    await settle();

    assert.equal(rowStartingWith(opened.component, 'Wan 2.1 1.3B'), 'Wan 2.1 1.3B · Q4_K_M · 4.94 GB · fits · ready');
    assert.equal(rowStartingWith(opened.component, 'Wan 2.2 5B · Q8_0'), 'Wan 2.2 5B · Q8_0 · 12.85 GB · fits · not installed');
    assert.equal(rowStartingWith(opened.component, 'Wan 2.2 5B · Q4_K_M'), 'Wan 2.2 5B · Q4_K_M · 8.5 GB · fits · ready');

    closePanel(opened.component);
    await opened.pending;
  });

  test('may not fit when the card is too small, and not checked when the memory could not be read', async () => {
    const small = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      gpu: () => ({ ...GPU, vramBytes: 2_000_000_000 }),
    });
    const first = await openPicker(small);
    first.component.handleInput(ENTER);
    await settle();
    assert.equal(rowStartingWith(first.component, 'Wan 2.2 5B · Q4_K_M'),
      'Wan 2.2 5B · Q4_K_M · 8.5 GB · may not fit · ready');
    closePanel(first.component);
    await first.pending;

    const unknown = createHost({
      store: settingsStore({ global: { ...STORED } }),
      states: { ...ALL_READY },
      gpu: () => ({ ...GPU, vramBytes: null }),
    });
    const second = await openPicker(unknown);
    second.component.handleInput(ENTER);
    await settle();
    assert.equal(rowStartingWith(second.component, 'Wan 2.2 5B · Q4_K_M'),
      'Wan 2.2 5B · Q4_K_M · 8.5 GB · not checked · ready');
    closePanel(second.component);
    await second.pending;
  });
});
