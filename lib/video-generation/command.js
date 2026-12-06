'use strict';
// T12 (S8 — video-generation): `/video-generation`, the ONE place this slice is configured.
//
// What the person sees, in this order:
//   1. the four sections of `sections.js` — `video`, `tts`, `music`, `engine` — in catalog order,
//      each with its effective option (project over global, else the first-run default) and that
//      option's state: `ready`, `no key`, `not installed` or `unconfigured`;
//   2. the options of the chosen section, each with its label, its state and the defaults stored
//      for it (`[global default]`, `[project default]`).
//
// The keys are the person's own choice: `d` writes the option as the GLOBAL default, `s` as this
// PROJECT's default, `enter` opens a section and then does what the row's state needs, and
// `escape` closes with nothing written. A local option that is not installed is installed after a
// confirmation stating its size and its licence; a local option with no pinned catalog entry says
// so in ONE fixed sentence and installs nothing; an API option with no key gets ONE fixed sentence
// naming the `/login` entry to choose, and this command never asks for, reads or stores a key; a
// ready option gets a notice with the two ways to make it the default. A default that is not
// `ready` is refused with ONE fixed sentence naming the option and its state, and a project write
// is refused by `settings.js` itself while Pi does not trust the project — this command states
// that module's own sentence and writes nothing of its own.
//
// The first run (S8) is not a second rule: when a section has no stored choice, the FIRST ready
// option in catalog order becomes the global default. That is `resolve.preflight`, run ONCE for
// all four sections when the picker opens, with the injected probe and `writeSetting` as its
// `writeDefault`. A render never writes and a repaint never re-runs the rule.
//
// The host. Pi 1.8 draws it with `ctx.ui.custom((tui, theme, keybindings, done) => component)`,
// where `done(value)` closes the overlay; this command's component implements `render(width)`,
// `handleInput(data)` and `invalidate()`, and reads the raw sequences Pi sends. A host without that
// seam gets the same rules through three `ctx.ui.select` steps (section, option, action). A host
// with neither answers `{ok:false, reason:'no-ui'}` and is not a failure. The registered handler
// catches everything and shows ONE fixed sentence, so a host that cannot draw the picker never
// takes the session down and never prints a stack.
//
// Every dependency is injected — `readSettings`, `writeSetting`, `probe`, `installer`,
// `serviceNames` and an optional `notify` that replaces the host's own — and
// `createVideoCommandDeps` builds them from the real modules of this slice. That is what lets a
// suite drive the whole command with no host, no binary, no network and no key.
//
// Contracts a later task may rely on:
// - `readSettings()` answers `{global, effective}`: the global document's own block, and the merged
//   block project over global that `settings.readVideoSettings` already resolves.
// - `writeSetting(entry)` is exactly `settings.writeVideoSetting`'s argument —
//   `{document, key, value}` — so a caller cannot widen the write to another document.
// - `installer.confirmation(optionId)` answers `{lines: string[], mode}` with the size and the
//   licence of what will be downloaded, or the exact engine command, and `null`/a throw when there is
//   nothing it can install; `installer.install(optionId, {signal, onProgress})` performs it and
//   rejects on failure. `onProgress` carries `phase`, `component`, `item`, `receivedBytes` and
//   `totalBytes` when the installer knows them, so the overlay draws the same facts the install has.
// - `serviceNames` is `auth.SERVICES`, read for the `/login` name a missing key sentence states.

const { WorkspaceError } = require('./errors.js');
const auth = require('./auth.js');
const piperCatalog = require('./piper/catalog.js');
const piperEngine = require('./piper/engine.js');
const piperInstall = require('./piper/install.js');
const { createReadiness } = require('./readiness.js');
const resolve = require('./resolve.js');
const { createRunner } = require('./runner.js');
const { videoRoots } = require('./roots.js');
const { SECTIONS } = require('./sections.js');
const settings = require('./settings.js');

const COMMAND_NAME = 'video-generation';
const DESCRIPTION = 'Choose the video, text to speech, music and render engine options: install a local one or open /login for a key, then press d for the global default or s for this project default';

// The raw sequences Pi 1.8 sends, plus the two letters the person chose.
const KEYS = Object.freeze({
  up: '\u001b[A',
  down: '\u001b[B',
  enter: '\r',
  escape: '\u001b',
  global: 'd',
  project: 's',
  upLetter: 'k',
  downLetter: 'j',
});

const STATES = Object.freeze(['ready', 'no key', 'not installed', 'unconfigured']);

// The four actions of the fallback's third step, in the order a person reads them.
const ACTIONS = Object.freeze([
  'Set as global default',
  'Set as project default',
  'Install or configure',
  'Cancel',
]);
const CANCEL = 'Cancel';

const FOOTER_SECTIONS = '↑/↓ move · enter open · esc close';
const FOOTER_OPTIONS = '↑/↓ move · d global default · s project default · enter install or configure · esc close';

// The install progress overlay: the phase words, the bar the same package draws elsewhere, and the
// one key it answers. The engine install has no byte total of its own, so it shows its phase and the
// command it runs and never a bar with an invented total.
const ENGINE_PHASE = 'Installing the piper engine';
const ENGINE_INSTALL_TIMEOUT_MS = 600000;
const PROGRESS_BAR_WIDTH = 20;
const BAR_FILLED = '█';
const BAR_EMPTY = '░';
const PROGRESS_CANCEL = 'esc cancel';

// ONE fixed sentence per outcome. Nothing read from a file, a key or a host message is formatted
// into any of these, and the two refusals name what they are about.
const MESSAGES = Object.freeze({
  picker_failed: 'video-generation could not show its picker; nothing was changed.',
  not_ready: (label, state) => `${label} is ${state}, so it cannot be the default; nothing was changed.`,
  no_key: (label, login) => `${label} has no key: run /login and choose "${login}".`,
  ready: (label) => `${label} is ready: press d for the global default or s for this project default.`,
  installing: (label) => `video-generation: installing ${label}`,
  installed: (label) => `${label} is installed.`,
  install_failed: (label) => `${label} could not be installed; nothing was installed.`,
  cancelled: 'Installation cancelled; nothing was installed.',
  no_pinned: (label) => `No pinned download exists for ${label}, so nothing was installed.`,
  global_saved: (key, label) => `Saved ${key} = ${label} as the global default.`,
  project_saved: (key, label) => `Saved ${key} = ${label} as this project default.`,
  write_failed: 'The default could not be saved; nothing was changed.',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// Every notice goes through one place: the injected `notify` when a caller offered one, else the
// host's own. A UI that throws is not a failed command.
function emit(ui, override, text, level) {
  try {
    if (typeof override === 'function') {
      override(text, level);
      return;
    }
    if (!ui || typeof ui.notify !== 'function') return;
    if (level === undefined) ui.notify(text);
    else ui.notify(text, level);
  } catch {
    // A host that cannot notify has already lost this sentence; it must not lose the session too.
  }
}

// Progress is best effort: it reports and never decides the outcome.
function setStatus(ui, text) {
  try {
    if (ui && typeof ui.setStatus === 'function') ui.setStatus(COMMAND_NAME, text);
  } catch {
    // See `emit`.
  }
}

// --- state ---------------------------------------------------------------------------------

function normalizeSettings(block) {
  const global = isPlainObject(block) && isPlainObject(block.global) ? block.global : {};
  const effective = isPlainObject(block) && isPlainObject(block.effective) ? block.effective : {};
  return { global, effective };
}

// The stored blocks, re-read into the session. A reader that throws leaves the rows with the
// settings they already show instead of replacing them with a guess.
function reloadSettings(session) {
  try {
    session.settings = normalizeSettings(session.deps.readSettings());
    return true;
  } catch {
    return false;
  }
}

// One readiness answer, from the injected probe, narrowed to the four states. A probe that throws
// or answers something else is `unconfigured`: readiness reports, it never refuses.
async function probeState(session, optionId) {
  try {
    const answer = await session.deps.probe(optionId);
    return STATES.includes(answer) ? answer : 'unconfigured';
  } catch {
    return 'unconfigured';
  }
}

// The catalog's own always-ready option is not probed at all: it installs nothing and holds no key,
// so asking would only invent a state.
async function reloadStates(session) {
  const states = {};
  for (const section of SECTIONS) {
    for (const option of section.options) {
      states[option.id] = option.alwaysReady === true ? 'ready' : await probeState(session, option.id);
    }
  }
  session.states = states;
}

function stateOfOption(session, option) {
  if (option.alwaysReady === true) return 'ready';
  const answer = session.states[option.id];
  return STATES.includes(answer) ? answer : 'unconfigured';
}

// The option in effect for a section: the stored choice through the one shared resolution, or
// nothing when the section has no valid stored value.
function chosenOption(section, settingsBlock) {
  const optionId = resolve.effectiveOption(section.id, { settings: settingsBlock });
  if (optionId === undefined) return null;
  return section.options.find((option) => option.id === optionId) ?? null;
}

// --- rows ----------------------------------------------------------------------------------

function sectionLine(session, section) {
  const option = chosenOption(section, session.settings.effective);
  const state = option === null ? 'unconfigured' : stateOfOption(session, option);
  return `${section.label} · ${option === null ? 'no choice' : option.label} · ${state}`;
}

// The defaults stored for one option. The global mark is the global document's own value. The
// project mark is shown when the merged block differs from it: a project value equal to the global
// one cannot be told apart by the merged read, and that value IS the global default anyway, so no
// row ever claims a project choice nobody made.
function marksFor(session, section, option) {
  const global = session.settings.global[section.id];
  const effective = session.settings.effective[section.id];
  const marks = [];
  if (global === option.id) marks.push('[global default]');
  if (effective === option.id && effective !== global) marks.push('[project default]');
  return marks;
}

function optionLine(session, section, option) {
  return [option.label, stateOfOption(session, option), ...marksFor(session, section, option)].join(' · ');
}

// The `/login` name of an API option's service, from the catalog of this slice. A name the injected
// map does not hold falls back to the option's own label, so the sentence is never half empty.
function loginName(session, option) {
  const names = session.deps.serviceNames;
  const entry = isPlainObject(names) && isPlainObject(names[option.service]) ? names[option.service] : null;
  const keyName = entry !== null && typeof entry.keyName === 'string' ? entry.keyName.trim() : '';
  return keyName === '' ? option.label : keyName;
}

// --- the actions -----------------------------------------------------------------------------

// `d` and `s`. The write is the one `settings.writeVideoSetting` argument, so the section key, the
// option validation and the untrusted-project refusal stay that module's; a refusal it raised is
// shown with its own fixed sentence and nothing else is written.
async function saveDefault(session, section, option, documentName) {
  const state = stateOfOption(session, option);
  if (state !== 'ready') {
    session.notify(MESSAGES.not_ready(option.label, state), 'error');
    return false;
  }
  try {
    await session.deps.writeSetting({ document: documentName, key: section.id, value: option.id });
  } catch (error) {
    session.notify(error instanceof WorkspaceError ? error.message : MESSAGES.write_failed, 'error');
    return false;
  }
  reloadSettings(session);
  session.notify(documentName === 'global'
    ? MESSAGES.global_saved(section.id, option.label)
    : MESSAGES.project_saved(section.id, option.label));
  return true;
}

function confirmationLines(confirmation) {
  if (!isPlainObject(confirmation) || !Array.isArray(confirmation.lines)) return [];
  return confirmation.lines.filter((line) => typeof line === 'string' && line.trim() !== '');
}

// --- the install progress overlay -------------------------------------------------------------

// The rendered monitor, and nothing else: these functions neither read the host nor write a byte, so
// a suite asserts the lines a person would see without a terminal.
function progressBar(percent) {
  const bounded = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const filled = Math.round((bounded / 100) * PROGRESS_BAR_WIDTH);
  return `${BAR_FILLED.repeat(filled)}${BAR_EMPTY.repeat(PROGRESS_BAR_WIDTH - filled)}`;
}

function bytesText(bytes) {
  return Number.isFinite(bytes) && bytes > 0 ? piperCatalog.formatBytes(bytes) : '0 B';
}

// ONE line per fact: `Downloading Piper · <item>`, then the bar with its percentage, then the bytes
// received of the bytes pinned, then the one key. The engine phase is three lines and no bar.
function progressLines(view) {
  const state = isPlainObject(view) ? view : {};
  const phase = isNonblankString(state.phase) ? state.phase : 'Downloading';
  if (phase === ENGINE_PHASE) {
    const rows = [ENGINE_PHASE];
    if (isNonblankString(state.command)) rows.push(state.command);
    rows.push(PROGRESS_CANCEL);
    return rows;
  }
  const who = [phase, isNonblankString(state.component) ? state.component : ''].filter((part) => part !== '').join(' ');
  const rows = [isNonblankString(state.item) ? `${who} · ${state.item}` : who];
  const total = Number.isFinite(state.totalBytes) && state.totalBytes > 0 ? state.totalBytes : null;
  if (total !== null) {
    const received = Number.isFinite(state.receivedBytes) && state.receivedBytes > 0 ? state.receivedBytes : 0;
    const percent = Math.min(100, Math.max(0, Math.floor((received * 100) / total)));
    rows.push(`${progressBar(percent)} ${percent}%`);
    rows.push(`${bytesText(received)} of ${piperCatalog.formatBytes(total)}`);
  }
  rows.push(PROGRESS_CANCEL);
  return rows;
}

// The same facts as ONE status line, for a host without the overlay seam. It regresses nothing: the
// status key is the one the command already used.
function progressStatus(view) {
  const state = isPlainObject(view) ? view : {};
  const phase = isNonblankString(state.phase) ? state.phase : 'Downloading';
  if (phase === ENGINE_PHASE) {
    return isNonblankString(state.command) ? `${ENGINE_PHASE}: ${state.command}` : ENGINE_PHASE;
  }
  const who = [phase, isNonblankString(state.component) ? state.component : ''].filter((part) => part !== '').join(' ');
  return isNonblankString(state.item) ? `${who} · ${state.item}` : who;
}

// The overlay while an install runs. A host with `ui.custom` gets a component that paints the lines
// above and answers escape with the caller's cancel; a host without it gets the same facts through
// `setStatus`. Closing is idempotent, so every path can close it exactly once.
function createInstallProgress(session, initial) {
  const state = { phase: 'Downloading', component: '', item: '', command: '', receivedBytes: null, totalBytes: null };
  const settings = isPlainObject(initial) ? initial : {};
  const start = { ...settings };
  delete start.onCancel;
  Object.assign(state, start);
  const onCancel = typeof settings.onCancel === 'function' ? settings.onCancel : null;
  const overlay = !(session.ui && typeof session.ui.custom === 'function');
  let tui = null;
  let finish = null;
  let closed = false;

  function paint() {
    if (overlay) {
      setStatus(session.ui, progressStatus(state));
      return;
    }
    try {
      if (tui && typeof tui.requestRender === 'function') tui.requestRender();
    } catch {
      // A host that cannot repaint has already lost this frame.
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    const done = finish;
    finish = null;
    if (done === null) return;
    try {
      done(null);
    } catch {
      // The overlay is the host's: a close that throws has already closed it.
    }
  }

  if (!overlay) {
    try {
      session.ui.custom((hostTui, _theme, _keybindings, done) => {
        tui = hostTui;
        finish = done;
        return {
          render(width) {
            const rows = progressLines(state);
            if (!Number.isInteger(width) || width <= 0) return rows;
            return rows.map((row) => (row.length > width ? row.slice(0, width) : row));
          },
          handleInput(data) {
            if (closed || data !== KEYS.escape) return;
            if (onCancel !== null) {
              try {
                onCancel();
              } catch {
                // The cancel is best effort; the install's own refusal is what ends it.
              }
            }
            close();
          },
          invalidate() {},
        };
      });
    } catch {
      finish = null;
    }
  }

  paint();
  return {
    update(progress) {
      if (isPlainObject(progress)) {
        for (const key of ['phase', 'component', 'item', 'command', 'receivedBytes', 'totalBytes']) {
          if (progress[key] !== undefined && progress[key] !== null) state[key] = progress[key];
        }
      }
      paint();
    },
    close,
  };
}

// `enter` on a local option that is not installed: the confirmation first (the pinned size and
// licence, or the exact engine command), then the install, then the rows are probed again. A piper
// row with no engine, no pinned binary and no installer is stated in its own sentence and nothing is
// asked, spawned or written. A cancel, a refusal and a failure all leave the option as it was.
async function installOption(session, option) {
  let confirmation = null;
  try {
    confirmation = await session.deps.installer.confirmation(option.id);
  } catch {
    confirmation = null;
  }
  const lines = confirmationLines(confirmation);
  if (lines.length === 0) {
    session.notify(option.id === 'piper'
      ? piperEngine.missingInstallerSentence(installPlatform())
      : MESSAGES.no_pinned(option.label), 'error');
    return false;
  }

  let confirmed = false;
  try {
    confirmed = (await session.ui.confirm(`Install ${option.label}?`, lines.join('\n'))) === true;
  } catch {
    confirmed = false;
  }
  if (!confirmed) return false;

  const mode = isPlainObject(confirmation) && typeof confirmation.mode === 'string' ? confirmation.mode : '';
  const controller = new AbortController();
  const progress = createInstallProgress(session, mode === 'engine'
    ? { phase: ENGINE_PHASE, command: isNonblankString(confirmation.command) ? confirmation.command : '', onCancel: () => controller.abort() }
    : { phase: 'Downloading', component: option.label, onCancel: () => controller.abort() });

  try {
    if (mode === 'voices') session.notify(piperEngine.ENGINE_SENTENCES.voice_missing);
    await session.deps.installer.install(option.id, {
      signal: controller.signal,
      onProgress: (update) => progress.update(update),
    });
    // A cancel that the installer could not stop is still a cancel: nothing is reported installed.
    if (controller.signal.aborted) {
      progress.close();
      session.notify(MESSAGES.cancelled, 'error');
      return false;
    }
    progress.close();
    await reloadStates(session);
    session.notify(MESSAGES.installed(option.label));
    return true;
  } catch (error) {
    progress.close();
    if (controller.signal.aborted) {
      session.notify(MESSAGES.cancelled, 'error');
      return false;
    }
    // A refusal that names its own cause (no pinned entry, a C library the binary cannot run on, a
    // platform the publisher ships no libraries for) reaches the person unchanged; anything else is
    // the one generic sentence.
    session.notify(error instanceof WorkspaceError ? error.message : MESSAGES.install_failed(option.label), 'error');
    return false;
  } finally {
    progress.close();
    setStatus(session.ui, undefined);
  }
}

// `enter` on a row: what that row's state needs. A local option that is not installed is the only
// action that installs; a missing key names the login to use; a ready option says how to make it a
// default; anything else is refused with the same sentence the two keys use.
async function configureOption(session, section, option) {
  const state = stateOfOption(session, option);
  if (state === 'not installed' && option.kind === 'local') return installOption(session, option);
  if (state === 'no key') {
    session.notify(MESSAGES.no_key(option.label, loginName(session, option)), 'error');
    return false;
  }
  if (state === 'ready') {
    session.notify(MESSAGES.ready(option.label));
    return false;
  }
  session.notify(MESSAGES.not_ready(option.label, state), 'error');
  return false;
}

// --- the overlay component --------------------------------------------------------------------

function createPicker({ session, tui, done }) {
  const view = { screen: 'sections', section: 0, index: 0, busy: false, closed: false };

  function invalidate() {
    try {
      if (tui && typeof tui.requestRender === 'function') tui.requestRender();
    } catch {
      // A host that cannot repaint has already lost this frame; nothing else is affected.
    }
  }

  function close() {
    if (view.closed) return;
    view.closed = true;
    try {
      done(null);
    } catch {
      // The overlay is the host's: a close that throws has already closed it.
    }
  }

  function currentSection() {
    return SECTIONS[view.section];
  }

  function currentOption() {
    return currentSection().options[view.index];
  }

  // One action at a time: a key arriving while a write or an install is in flight is dropped
  // rather than racing the first one, and the frame is repainted when the action ends.
  function act(task) {
    view.busy = true;
    void (async () => {
      try {
        await task();
      } finally {
        view.busy = false;
        invalidate();
      }
    })();
  }

  function move(delta) {
    const count = view.screen === 'sections' ? SECTIONS.length : currentSection().options.length;
    view.index = (view.index + delta + count) % count;
    invalidate();
  }

  function lines() {
    const rows = [];
    if (view.screen === 'sections') {
      rows.push(COMMAND_NAME);
      SECTIONS.forEach((section, index) => {
        rows.push(`${index === view.index ? '▸ ' : '  '}${sectionLine(session, section)}`);
      });
      rows.push(FOOTER_SECTIONS);
      return rows;
    }
    const section = currentSection();
    rows.push(`${COMMAND_NAME} · ${section.label}`);
    section.options.forEach((option, index) => {
      rows.push(`${index === view.index ? '▸ ' : '  '}${optionLine(session, section, option)}`);
    });
    rows.push(FOOTER_OPTIONS);
    return rows;
  }

  function render(width) {
    const rows = lines();
    if (!Number.isInteger(width) || width <= 0) return rows;
    return rows.map((row) => (row.length > width ? row.slice(0, width) : row));
  }

  function enter() {
    if (view.screen === 'sections') {
      view.section = view.index;
      view.index = 0;
      view.screen = 'options';
      invalidate();
      return;
    }
    act(() => configureOption(session, currentSection(), currentOption()));
  }

  function handleInput(data) {
    if (view.closed || view.busy || typeof data !== 'string') return;
    if (data === KEYS.escape) {
      close();
      return;
    }
    if (data === KEYS.up || data === KEYS.upLetter) {
      move(-1);
      return;
    }
    if (data === KEYS.down || data === KEYS.downLetter) {
      move(1);
      return;
    }
    if (data === KEYS.enter) {
      enter();
      return;
    }
    // The two default keys belong to an option row: on the section screen there is no option to
    // write yet, and a section is not an option.
    if (view.screen !== 'options') return;
    if (data === KEYS.global) {
      act(() => saveDefault(session, currentSection(), currentOption(), 'global'));
      return;
    }
    if (data === KEYS.project) act(() => saveDefault(session, currentSection(), currentOption(), 'project'));
  }

  return { render, handleInput, invalidate };
}

// --- the fallback for a host with ui.select only ------------------------------------------------

// One selection, answered as an index into `lines`, or `null` for a cancel, an unknown answer, a
// host that throws or a closed prompt.
async function selectLine(ui, title, lines) {
  let answer;
  const offered = lines.includes(CANCEL) ? [...lines] : [...lines, CANCEL];
  try {
    answer = await ui.select(title, offered);
  } catch {
    return null;
  }
  if (typeof answer !== 'string' || answer === CANCEL) return null;
  const index = lines.indexOf(answer);
  return index < 0 ? null : index;
}

// Section, option, action: the same rules as the picker with one step per selection, because a
// `select` cannot repaint a list between two choices.
async function runSelectFallback(session) {
  const ui = session.ui;
  const sectionIndex = await selectLine(ui, COMMAND_NAME, SECTIONS.map((section) => sectionLine(session, section)));
  if (sectionIndex === null) return { ok: true, cancelled: true };
  const section = SECTIONS[sectionIndex];

  const options = section.options.map((option) => optionLine(session, section, option));
  const optionIndex = await selectLine(ui, `${COMMAND_NAME} · ${section.label}`, options);
  if (optionIndex === null) return { ok: true, cancelled: true };
  const option = section.options[optionIndex];

  const actionIndex = await selectLine(ui, `${COMMAND_NAME} · ${option.label}`, ACTIONS);
  if (actionIndex === null) return { ok: true, cancelled: true };
  const action = ACTIONS[actionIndex];

  if (action === ACTIONS[0]) await saveDefault(session, section, option, 'global');
  else if (action === ACTIONS[1]) await saveDefault(session, section, option, 'project');
  else if (action === ACTIONS[2]) await configureOption(session, section, option);
  return { ok: true, cancelled: false };
}

// --- the real dependencies ---------------------------------------------------------------------

// The platform an install is decided for: the catalog's own key, or the Node platform on a host the
// catalog does not name, so the sentences still distinguish Windows from the rest.
function installPlatform() {
  const key = piperCatalog.currentPlatform();
  return key === null ? process.platform : key;
}

// The confirmation of a voice-only install: the same three lines `piperInstall.confirmationLines`
// owns, per file, with the voice's own licence.
function voiceConfirmationLines(catalog) {
  const lines = [];
  const voices = isPlainObject(catalog) && Array.isArray(catalog.voices) ? catalog.voices : [];
  for (const voice of voices) {
    if (!isPlainObject(voice)) continue;
    const files = Array.isArray(voice.files) ? voice.files : [];
    for (const file of files) {
      if (!isPlainObject(file)) continue;
      lines.push(...piperInstall.confirmationLines({ ...file, licence: voice.licence }));
    }
  }
  return lines;
}

function pinnedRow(catalog, platform) {
  try {
    return piperCatalog.binaryEntryOf(platform, catalog);
  } catch {
    return null;
  }
}

// The installer of the shipped local voice, engine-aware:
//
// 1. An engine that answers (this package's own install, `piper` on PATH or the Python module) means
//    ONLY the voices are downloaded, and the confirmation says the voice is the model it reads.
// 2. No engine and a pinned binary row means the native binary is installed first, with no manual
//    step — the confirmation is that row's own size, licence and digest provenance.
// 3. No engine and no row means the detected installer's exact command is confirmed and run, and
//    then the engine is resolved again and the voices are installed. The sentence and the argv come
//    from the same detection, so the text cannot name a tool the code would not run. When neither uv
//    nor pipx answers (pip on Windows) the command states that one sentence and runs nothing.
//
// Everything it runs is the fixed-argv machinery of `piper/install.js` and the injected runner — the
// tar runner and the bounded transport are its own, and only it owns the unpacking argv.
function createInstaller({ installRoot, catalog, fetchImpl, platform, resolveEngine, run, installBinary, installVoice } = {}) {
  const hostPlatform = platform === undefined ? installPlatform() : platform;
  const child = typeof run === 'function' ? run : createRunner();
  const engineOf = typeof resolveEngine === 'function'
    ? resolveEngine
    : () => piperEngine.resolveEngine({ root: installRoot, platform: hostPlatform, run: child });
  const binaryInstall = typeof installBinary === 'function' ? installBinary : piperInstall.installBinary;
  const voiceInstall = typeof installVoice === 'function' ? installVoice : piperInstall.installVoice;

  async function resolveOnce() {
    try {
      return await engineOf();
    } catch {
      return null;
    }
  }

  // Detection answers ONCE per installer: the confirmation draws the command from it and the
  // install runs that same answer. A second probe could pick a different tool, or none, and the
  // person would have authorized a command nobody ran.
  let detected = null;
  let detectionDone = false;
  async function detectOnce() {
    if (detectionDone) return detected;
    detectionDone = true;
    try {
      detected = await piperEngine.detectInstaller({ platform: hostPlatform, run: child });
    } catch {
      detected = null;
    }
    return detected;
  }

  function sharedOf(options) {
    const settings = isPlainObject(options) ? options : {};
    return { root: installRoot, catalog, fetchImpl, signal: settings.signal, onProgress: settings.onProgress };
  }

  async function installVoices(options) {
    const shared = sharedOf(options);
    const voices = isPlainObject(catalog) && Array.isArray(catalog.voices) ? catalog.voices : [];
    for (const voice of voices) {
      if (!isPlainObject(voice) || typeof voice.id !== 'string') continue;
      await voiceInstall({ ...shared, voice: voice.id });
    }
  }

  return {
    async confirmation(optionId) {
      if (optionId !== 'piper') return null;
      if (await resolveOnce() !== null) return { mode: 'voices', lines: voiceConfirmationLines(catalog) };
      // Both paths continue into the voices, so both confirmations name every voice file that will
      // be downloaded. A confirmation that stopped at the engine would authorize less than it runs.
      const row = pinnedRow(catalog, hostPlatform);
      if (row !== null) {
        return { mode: 'native', lines: [...piperInstall.confirmationLines(row), ...voiceConfirmationLines(catalog)] };
      }
      const installer = await detectOnce();
      if (installer === null) return null;
      return {
        mode: 'engine',
        command: installer.command,
        lines: [piperEngine.installerInstallSentence(installer), ...voiceConfirmationLines(catalog)],
      };
    },
    async install(optionId, options = {}) {
      const settings = isPlainObject(options) ? options : {};
      if (await resolveOnce() !== null) {
        await installVoices(settings);
        return { mode: 'voices' };
      }
      const row = pinnedRow(catalog, hostPlatform);
      if (row !== null) {
        await binaryInstall(sharedOf(settings));
        await installVoices(settings);
        return { mode: 'native' };
      }
      const installer = await detectOnce();
      if (installer === null) {
        throw new WorkspaceError('engine_installer_missing', piperEngine.missingInstallerSentence(hostPlatform));
      }
      if (settings.signal !== undefined && settings.signal.aborted === true) {
        throw new WorkspaceError('install_cancelled', MESSAGES.cancelled);
      }
      if (typeof settings.onProgress === 'function') {
        try {
          settings.onProgress({ phase: ENGINE_PHASE, command: installer.command });
        } catch {
          // The caller's renderer never decides the outcome of an install.
        }
      }
      let outcome = null;
      try {
        outcome = await child(installer.bin, installer.argv, { timeoutMs: ENGINE_INSTALL_TIMEOUT_MS, signal: settings.signal });
      } catch {
        outcome = null;
      }
      // Cancelled is read FIRST: an abort kills the child, so its result looks like a failure, and a
      // person who said stop must read that they stopped, not that the install broke.
      if (settings.signal !== undefined && settings.signal.aborted === true) {
        throw new WorkspaceError('install_cancelled', MESSAGES.cancelled);
      }
      if (!isPlainObject(outcome) || outcome.status !== 0 || (outcome.error !== null && outcome.error !== undefined)) {
        throw new WorkspaceError('engine_install_failed', MESSAGES.install_failed('Piper'));
      }
      if (await resolveOnce() === null) {
        throw new WorkspaceError('engine_install_failed', MESSAGES.install_failed('Piper'));
      }
      await installVoices(settings);
      return { mode: 'engine' };
    },
  };
}

// The dependencies of one invocation, from the real modules of this slice. The global block is read
// from Pi's global document on its own (no host view, no project document), and the effective one
// through `settings.readVideoSettings`, which is the host's merged view when Pi offers it.
function createVideoCommandDeps({ ctx, pi, env = process.env, resolveEngine } = {}) {
  const live = isPlainObject(ctx) ? ctx : {};
  const globalOnly = { ...live, isProjectTrusted: () => false };
  const roots = videoRoots({ ctx: live, env });
  const run = createRunner();
  const readiness = createReadiness({
    registry: live.modelRegistry,
    installRoot: roots.installRoot,
    run,
  });
  return {
    readSettings: () => ({
      global: settings.readVideoSettings({ ctx: globalOnly, env }),
      effective: settings.readVideoSettings({ pi, ctx: live, env }),
    }),
    writeSetting: (entry) => settings.writeVideoSetting({ ...entry, ctx: live, env }),
    probe: readiness.probe,
    installer: createInstaller({
      installRoot: roots.installRoot,
      catalog: piperCatalog.CATALOG,
      fetchImpl: globalThis.fetch,
      platform: installPlatform(),
      resolveEngine: typeof resolveEngine === 'function'
        ? resolveEngine
        : () => piperEngine.resolveEngine({ root: roots.installRoot, platform: installPlatform(), run }),
      run,
    }),
    serviceNames: auth.SERVICES,
  };
}

// --- the command -------------------------------------------------------------------------------

async function runVideoGenerationCommand(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const ctx = isPlainObject(opts.ctx) ? opts.ctx : {};
  const ui = isPlainObject(ctx.ui) ? ctx.ui : {};
  // Neither seam: no picker can exist, and nothing else is read, probed or written.
  if (typeof ui.custom !== 'function' && typeof ui.select !== 'function') {
    return { ok: false, cancelled: false, reason: 'no-ui' };
  }
  const deps = isPlainObject(opts.deps) ? opts.deps : createVideoCommandDeps({ ctx, pi: opts.pi, env: opts.env });
  const session = {
    deps,
    ui,
    notify: (text, level) => emit(ui, deps.notify, text, level),
    settings: normalizeSettings(deps.readSettings()),
    states: {},
  };

  // The readiness probe is asked ONCE for every option before the first paint, because the rows and
  // `preflight` need the same answers and a probe may spawn a binary or read a file: one round is
  // enough, and `preflight` is handed the answers it already has.
  await reloadStates(session);

  // S8: the first run is decided ONCE, before the first paint, by the rule the tools use. A section
  // with a stored choice is left exactly as it is, ready or not. Its probe is this synchronous view
  // of the answers above — `preflight` compares each answer directly, so an answer arriving later
  // would be no answer at all.
  await resolve.preflight({
    settings: session.settings.effective,
    probe: (optionId) => session.states[optionId] ?? 'unconfigured',
    writeDefault: (entry) => deps.writeSetting(entry),
  });
  reloadSettings(session);

  if (typeof ui.custom === 'function') {
    const answer = await ui.custom((tui, _theme, _keybindings, done) => createPicker({ session, tui, done }));
    return { ok: true, cancelled: answer === null || answer === undefined };
  }
  return runSelectFallback(session);
}

function registerVideoGenerationCommand(pi, deps) {
  if (!pi || typeof pi.registerCommand !== 'function') return false;
  pi.registerCommand(COMMAND_NAME, {
    description: DESCRIPTION,
    handler: async (args, ctx) => {
      try {
        return await runVideoGenerationCommand({ args, ctx, pi, deps });
      } catch {
        // The one silent-until-reported path: a picker the host could not draw, a settings document
        // it could not read or a first-run write it could not save is ONE fixed sentence — never
        // the host's message, a path or a stack.
        emit(isPlainObject(ctx) ? ctx.ui : undefined, isPlainObject(deps) ? deps.notify : undefined, MESSAGES.picker_failed, 'error');
        return { ok: false, cancelled: false, reason: 'failed' };
      }
    },
  });
  return true;
}

module.exports = {
  DESCRIPTION,
  MESSAGES,
  createInstaller,
  createVideoCommandDeps,
  progressLines,
  registerVideoGenerationCommand,
  runVideoGenerationCommand,
};
