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
// all four sections when the probe pass SETTLES, with the answers it already has and `writeSetting`
// as its `writeDefault`. A render never writes and a repaint never re-runs the rule.
//
// The panel opens at once (S14): `runVideoGenerationCommand` mounts the picker without waiting for a
// single readiness answer, and the FIRST call to the component's `render` schedules the probe pass —
// one probe per option CONCURRENTLY, repainting each row as its own answer arrives. A component the
// host never paints starts nothing, so no probe can spawn before the first frame. A row with no
// answer yet reads `checking…`, which is not a fifth state but the absence of one. When the pass
// settles the first-run rule above runs once, the settings are read again and the frame is
// repainted; a write that rejects is ONE fixed sentence and the panel stays open — its own sentence,
// because the rule writes section by section and the sections before the refusal are already
// stored. The command probes OFFLINE (`probe(optionId, { offline: true })`), so opening the panel
// never downloads the HyperFrames package. A host without the picker seam gets the whole pass before
// its first `select`, because a `select` cannot repaint a list between two choices.
//
// The frame is the sibling `/image-generation` panel's (S14): the top rule with the painted title and
// the `esc` hint, one blank row above the list and one below it, the rows in `│ … │`, the painted
// legend and `╰───╯`. Every role comes from `lib/tui-paint.js` — never a colour named here — the
// focused row carries the `selectedBg` band AND the monochrome `▸` mark, and every line is exactly
// the width it was given. Below the minimum frame width or row count the panel draws the one
// enlargement line its sibling draws.
//
// The host. Pi 1.8 draws it with `ctx.ui.custom((tui, theme, keybindings, done) => component)`,
// where `done(value)` closes the overlay; this command's component implements `render(width)`,
// `handleInput(data)` and `invalidate()`. A key is resolved in TWO passes: every action through the
// host's own manager first (`keybindings.matches(data, 'tui.select.up' | …)`), in action order, and
// only when none matched, every action through the raw bytes. An injected binding therefore always
// beats a raw fallback, and an absent, partial or throwing manager never removes a key. `cancel` is
// answered before any in-flight guard, so `esc` and Ctrl-C close the panel whenever the footer says
// they do — an install or a write already running keeps running and reports its own outcome. A host
// without that seam gets the same rules through three `ctx.ui.select` steps (section, option,
// action). A host with neither answers `{ok:false, reason:'no-ui'}` and is not a failure. The
// registered handler catches everything and shows ONE fixed sentence, so a host that cannot draw the
// picker never takes the session down and never prints a stack.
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
const palette = require('../tui-paint.js');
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
const PANEL_TITLE = 'Video generation';
const DESCRIPTION = 'Choose the video, text to speech, music and render engine options: install a local one or open /login for a key, then press d for the global default or s for this project default';

// The host's own binding for a key, in the order the panel asks them. `d` and `s` are this command's
// letters and have no binding of their own; they are matched from the raw bytes only.
const KEY_BINDINGS = Object.freeze({
  up: 'tui.select.up',
  down: 'tui.select.down',
  confirm: 'tui.select.confirm',
  cancel: 'tui.select.cancel',
});

// The raw bytes behind every key: what still drives the panel when the host's manager is absent,
// partial or throws. `\u001bOA`/`\u001bOB` are the application-cursor spellings of the same arrows.
const RAW_KEYS = Object.freeze({
  up: Object.freeze(['\u001b[A', '\u001bOA', 'k']),
  down: Object.freeze(['\u001b[B', '\u001bOB', 'j']),
  confirm: Object.freeze(['\r', '\n']),
  cancel: Object.freeze(['\u001b', '\u0003']),
  global: Object.freeze(['d']),
  project: Object.freeze(['s']),
});

// The one byte the install progress overlay answers; it advertises exactly this key and no other.
const PROGRESS_CANCEL_BYTE = '\u001b';

const STATES = Object.freeze(['ready', 'no key', 'not installed', 'unconfigured']);
// A row whose probe has not answered yet. It is the ABSENCE of a state, never a fifth one.
const CHECKING = 'checking…';

// The frame of the panel, the sibling `/image-generation` view's own numbers: the top rule and the
// bottom rule, one blank row above the list and one below it, and one content row is the least that
// is worth drawing. Below the minimum width the panel draws one enlargement line instead.
const FIXED_ROWS = 5;
const MIN_WIDTH = 24;
const DEFAULT_AVAILABLE_ROWS = 24;
const OVERLAY_MAX_ROWS = 24;
const TOO_NARROW = 'Video generation — enlarge the terminal';
const FOCUS_MARK = '▸ ';
const IDLE_MARK = '  ';
const SEPARATOR = ' · ';

// The state a row paints itself with. Colour never carries the answer alone: the word is always
// spelled out, so a monochrome terminal loses nothing.
const STATE_ROLES = Object.freeze({ ready: 'success', 'no key': 'warning' });

// The legend of each screen, exactly as the panel's own keys spell it. `priority` decides what a
// narrow legend drops first, and `esc` always outlives the other tokens.
const LEGENDS = Object.freeze({
  sections: Object.freeze([
    Object.freeze({ key: '↑↓', text: '↑↓ move', short: '↑↓', priority: 60 }),
    Object.freeze({ key: 'enter', text: 'enter open', short: 'enter', priority: 50 }),
    Object.freeze({ key: 'esc', text: 'esc close', short: 'esc close', priority: 80 }),
  ]),
  options: Object.freeze([
    Object.freeze({ key: '↑↓', text: '↑↓ move', short: '↑↓', priority: 60 }),
    Object.freeze({ key: 'enter', text: 'enter install/configure', short: 'enter', priority: 50 }),
    Object.freeze({ key: 'd', text: 'd global', short: 'd global', priority: 40 }),
    Object.freeze({ key: 's', text: 's project', short: 's project', priority: 30 }),
    Object.freeze({ key: 'esc', text: 'esc close', short: 'esc close', priority: 70 }),
  ]),
});

// The four actions of the fallback's third step, in the order a person reads them.
const ACTIONS = Object.freeze([
  'Set as global default',
  'Set as project default',
  'Install or configure',
  'Cancel',
]);
const CANCEL = 'Cancel';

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
  // The first run writes one section at a time and stops at the first refusal, so the sections before
  // it ARE stored. This sentence is the `d`/`s` one above with the truth it cannot state there.
  first_run_write_failed: 'The first-run default could not be saved for every section; some sections may already have a default stored.',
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
//
// One option, asked once: its answer into the session and a repaint. The promise never rejects, so a
// caller may start it and never await it.
function askOption(session, option, repaint) {
  if (option.alwaysReady === true) {
    session.states[option.id] = 'ready';
    repaint();
    return Promise.resolve();
  }
  return probeState(session, option.id).then((state) => {
    session.states[option.id] = state;
    repaint();
  });
}

// One pass, every option of every section AT ONCE: the panel is on screen before this begins, and
// each answer repaints as it arrives instead of the frame waiting for the slowest probe.
async function runProbePass(session, repaint) {
  const pending = [];
  for (const section of SECTIONS) {
    for (const option of section.options) pending.push(askOption(session, option, repaint));
  }
  await Promise.allSettled(pending);
}

// The pass the picker starts with its FIRST FRAME, and the whole of what a `select` host gets before
// its first prompt: the probes, then the first-run rule ONCE over the answers already in hand, then
// the settings read again and one repaint. A write that rejects is ONE fixed sentence — the panel
// stays open with the rows it has, because a settings document nobody could write is not a reason
// to lose the screen.
async function runReadinessPass(session, repaint) {
  await runProbePass(session, repaint);
  try {
    await resolve.preflight({
      settings: session.settings.effective,
      probe: (optionId) => session.states[optionId] ?? 'unconfigured',
      writeDefault: (entry) => session.deps.writeSetting(entry),
    });
  } catch {
    session.notify(MESSAGES.first_run_write_failed, 'error');
  }
  reloadSettings(session);
  repaint();
}

// What a row reads while its probe is still out. The absence of an answer is `checking…` and never
// a guess at one of the four states.
function stateOfOption(session, option) {
  if (option.alwaysReady === true) return 'ready';
  const answer = session.states[option.id];
  return STATES.includes(answer) ? answer : CHECKING;
}

function stateRole(state) {
  return STATE_ROLES[state] ?? 'dim';
}

// The actions in the order BOTH passes ask them, so a key resolved by the host's own bindings and
// the same key resolved from the raw bytes reach the same action. `d` and `s` are this command's
// letters and have no binding of their own.
const ACTIONS_ORDER = Object.freeze(['cancel', 'up', 'down', 'confirm', 'global', 'project']);

// --- keys and measurement ----------------------------------------------------------------

// The action the host's own manager names for this key, or `null` when it names none. An absent,
// partial or throwing manager answers nothing here, and the raw bytes below still drive the panel.
function boundAction(keybindings, data) {
  if (keybindings === null || typeof keybindings !== 'object'
    || typeof keybindings.matches !== 'function') return null;
  for (const name of ACTIONS_ORDER) {
    const binding = KEY_BINDINGS[name];
    if (binding === undefined) continue;
    try {
      if (keybindings.matches(data, binding) === true) return name;
    } catch {
      // This binding is unanswerable; the next one, and the raw bytes, still are.
    }
  }
  return null;
}

// The action the raw bytes name for this key, or `null` when they name none.
function rawAction(data) {
  for (const name of ACTIONS_ORDER) {
    const raw = RAW_KEYS[name];
    if (Array.isArray(raw) && raw.includes(data)) return name;
  }
  return null;
}

// One key, resolved in TWO passes: every action through the host's bindings first, in action order,
// and only when none of them matched, every action through the raw bytes. Resolving action by action
// instead would let a raw fallback for an earlier action beat an injected binding for a later one —
// `k` for up would swallow a `tui.select.confirm` the person remapped to `k`.
function resolveAction(keybindings, data) {
  const bound = boundAction(keybindings, data);
  return bound === null ? rawAction(data) : bound;
}

// A Kitty key-RELEASE event repeats a key that already acted when it was pressed, so it is dropped
// instead of acting twice. Bracketed paste is never a release, even when it holds the same bytes.
function isReleaseEvent(data) {
  if (data.includes('\u001b[200~')) return false;
  if (data.includes(':3u') || data.includes(':3~')) return true;
  return [':3A', ':3B', ':3C', ':3D', ':3H', ':3F', ':3P', ':3Q', ':3S'].some((mark) => data.includes(mark));
}

// Every width below is measured on the PLAIN text a row is composed of, before any role paints it,
// so a painted line is exactly as wide as the plain one and no escape sequence is ever counted or
// cut in half.
function plainLength(text) {
  return [...String(text)].length;
}

function fitPlain(text, width) {
  const clean = String(text).split('\n')[0] ?? '';
  if (plainLength(clean) <= width) return clean;
  const chars = [...clean];
  return `${chars.slice(0, Math.max(0, width - 1)).join('')}…`;
}

function padPlain(text, width) {
  const clipped = fitPlain(text, width);
  return clipped + ' '.repeat(Math.max(0, width - plainLength(clipped)));
}

// A row is a list of `[role, text]` parts; a part with no role is a separator and is painted with
// the palette's own label role, so no role is decided outside `lib/tui-paint.js`.
function partsText(parts) {
  return parts.map((part) => part[1]).join('');
}

// The first row of a window that holds the cursor: the sibling view's own rule, so the cursor is
// always one of the rows drawn.
function windowStart(cursor, visible, total) {
  if (total <= visible) return 0;
  if (cursor < visible) return 0;
  return Math.min(cursor - visible + 1, Math.max(0, total - visible));
}

// The window the available rows allow: the largest one whose own rows plus the `↑ n more` /
// `↓ n more` markers still fit. A host too short for a marker loses the marker, never the cursor.
function paginate(total, area, cursor) {
  if (total <= 0) return { start: 0, visible: 0, up: 0, down: 0 };
  if (area <= 0) return { start: 0, visible: 0, up: 0, down: 0 };
  if (total <= area) return { start: 0, visible: total, up: 0, down: 0 };
  const at = Math.min(Math.max(0, cursor), total - 1);
  for (let visible = Math.min(area, total); visible >= 1; visible -= 1) {
    const start = windowStart(at, visible, total);
    const up = start;
    const down = Math.max(0, total - (start + visible));
    if (visible + (up > 0 ? 1 : 0) + (down > 0 ? 1 : 0) <= area) {
      return { start, visible, up, down };
    }
  }
  return { start: at, visible: 1, up: 0, down: 0 };
}

// The rows a bottom-anchored overlay may draw, clamped the way the `/warp` panel clamps its own: a
// host that cannot answer gets the finite default instead of an unbounded frame.
function overlayRows(hostTui) {
  let rows = DEFAULT_AVAILABLE_ROWS;
  try {
    const value = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
    if (Number.isFinite(value) && value > 0) rows = Math.min(value, OVERLAY_MAX_ROWS);
  } catch {
    // A hostile host object never breaks the frame.
  }
  return rows;
}

// The option in effect for a section: the stored choice through the one shared resolution, or
// nothing when the section has no valid stored value.
function chosenOption(section, settingsBlock) {
  const optionId = resolve.effectiveOption(section.id, { settings: settingsBlock });
  if (optionId === undefined) return null;
  return section.options.find((option) => option.id === optionId) ?? null;
}

// --- rows ----------------------------------------------------------------------------------

// One section row as the parts a frame paints: the section, its effective option and that option's
// state, the state carrying its own role. The plain text of these parts is what the `select` fallback
// shows, so both surfaces state exactly the same facts.
function sectionRowParts(session, section) {
  const option = chosenOption(section, session.settings.effective);
  const state = option === null ? 'unconfigured' : stateOfOption(session, option);
  return [
    ['value', section.label],
    ['label', SEPARATOR],
    ['value', option === null ? 'no choice' : option.label],
    ['label', SEPARATOR],
    [stateRole(state), state],
  ];
}

function sectionLine(session, section) {
  return partsText(sectionRowParts(session, section));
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

// One option row, the same shape: its label, its state and the defaults stored for it.
function optionRowParts(session, section, option) {
  const state = stateOfOption(session, option);
  const parts = [
    ['value', option.label],
    ['label', SEPARATOR],
    [stateRole(state), state],
  ];
  for (const mark of marksFor(session, section, option)) {
    parts.push(['label', SEPARATOR], ['label', mark]);
  }
  return parts;
}

function optionLine(session, section, option) {
  return partsText(optionRowParts(session, section, option));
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
            if (closed || data !== PROGRESS_CANCEL_BYTE) return;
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
// licence, or the exact engine command), then the install, then THAT option is probed again and its
// row repainted. A piper row with no engine, no pinned binary and no installer is stated in its own
// sentence and nothing is asked, spawned or written. A cancel, a refusal and a failure all leave the
// option as it was.
async function installOption(session, option, repaint) {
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
    // ONE option, and it is not awaited: the install just answered for this row, so the row catches up
    // on its own and a probe that never answers cannot leave the panel busy and deaf. Re-probing the
    // whole catalog instead would put a hung probe of an unrelated option in the key path.
    void askOption(session, option, repaint);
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
async function configureOption(session, section, option, repaint) {
  const state = stateOfOption(session, option);
  if (state === 'not installed' && option.kind === 'local') return installOption(session, option, repaint);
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

function createPicker({ session, tui, theme, keybindings, done, rowsAvailable }) {
  const view = { screen: 'sections', section: 0, index: 0, busy: false, closed: false };
  let started = false;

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

  // --- the frame -----------------------------------------------------------------------------
  // Every rule below computes its fill from the PLAIN text it is about to paint, so a painted line
  // is exactly as wide as the plain one and nothing is measured through an escape sequence.

  function border(text) {
    return palette.paint(theme, 'border', text);
  }

  function title() {
    if (view.screen === 'sections') return `${PANEL_TITLE} · ${SECTIONS.length} sections`;
    return `${PANEL_TITLE} · ${currentSection().label}`;
  }

  function frameTop(width) {
    const shown = fitPlain(title(), Math.max(1, width - 11));
    const fill = Math.max(0, width - 11 - plainLength(shown));
    return `${border('╭─')} ${palette.title(theme, shown)} ${border('─'.repeat(fill))} ${palette.key(theme, 'esc')} ${border('─╮')}`;
  }

  function frameBottom(width) {
    return border(`╰${'─'.repeat(Math.max(0, width - 2))}╯`);
  }

  function blankRow(width) {
    return `${border('│')}${' '.repeat(Math.max(0, width - 2))}${border('│')}`;
  }

  // One row of one role: the two `↑/↓ n more` counts.
  function plainRow(width, text, role) {
    const inner = Math.max(1, width - 4);
    return `${border('│')} ${palette.paint(theme, role, padPlain(text, inner))} ${border('│')}`;
  }

  // One content row. The focused row is the whole padded line in the `selectedBg` band, so the band
  // spans the frame the way the sibling's does; every other row keeps its own role per part.
  function contentRow(width, parts, focused) {
    const inner = Math.max(1, width - 4);
    const plain = partsText(parts);
    if (focused === true) {
      return `${border('│')} ${palette.highlight(theme, padPlain(plain, inner), true)} ${border('│')}`;
    }
    if (plainLength(plain) > inner) return plainRow(width, plain, 'value');
    const painted = parts.map(([role, text]) => palette.paint(theme, role ?? 'value', text)).join('');
    return `${border('│')} ${painted}${' '.repeat(Math.max(0, inner - plainLength(plain)))} ${border('│')}`;
  }

  // The legend row. At the minimum width the inner span is 20 cells and the compacted legend never
  // needs more than 19, so `palette.legendRow` always fits inside the frame. The palette decides
  // which entries survive; the same selection painted with no theme is the plain width of what it
  // kept, which is what pads the row out to the frame.
  function legendRow(width) {
    const inner = Math.max(1, width - 4);
    const entries = LEGENDS[view.screen] ?? LEGENDS.sections;
    const painted = palette.legendRow(theme, entries, inner, plainLength);
    const plain = palette.legendRow(null, entries, inner, plainLength);
    const rest = ' '.repeat(Math.max(0, inner - plainLength(plain)));
    return `${border('│')} ${painted}${rest} ${border('│')}`;
  }

  function screenRows() {
    if (view.screen === 'sections') {
      return SECTIONS.map((section) => ({ parts: sectionRowParts(session, section) }));
    }
    const section = currentSection();
    return section.options.map((option) => ({ parts: optionRowParts(session, section, option) }));
  }

  // The rows this host can give a bottom-anchored overlay, or the finite default when it cannot say.
  function availableRows() {
    let raw;
    try {
      raw = typeof rowsAvailable === 'function' ? rowsAvailable() : rowsAvailable;
    } catch {
      return DEFAULT_AVAILABLE_ROWS;
    }
    const rows = Math.floor(Number(raw));
    return Number.isFinite(rows) && rows > 0 ? rows : DEFAULT_AVAILABLE_ROWS;
  }

  // The frame is drawn on the first call, and THAT is what starts the probe pass, once: a host which
  // has not painted yet has spawned nothing, and a component nobody renders starts nothing at all.
  function render(width) {
    if (!started) {
      started = true;
      queueMicrotask(() => {
        void runReadinessPass(session, invalidate);
      });
    }
    const w = Math.floor(Number(width));
    if (!Number.isFinite(w) || w <= 0) return [];
    const maxRows = availableRows();
    // Below the minimum the panel draws the ONE line its sibling draws, instead of a frame whose
    // rows could not be read.
    if (w < MIN_WIDTH || maxRows < FIXED_ROWS + 1) return [padPlain(fitPlain(TOO_NARROW, w), w)];
    const rows = screenRows();
    const plan = paginate(rows.length, maxRows - FIXED_ROWS, view.index);
    const lines = [frameTop(w), blankRow(w)];
    if (plan.up > 0) lines.push(plainRow(w, `↑ ${plan.up} more`, 'count'));
    rows.slice(plan.start, plan.start + plan.visible).forEach((row, offset) => {
      const focused = plan.start + offset === view.index;
      lines.push(contentRow(w, [[null, focused ? FOCUS_MARK : IDLE_MARK], ...row.parts], focused));
    });
    if (plan.down > 0) lines.push(plainRow(w, `↓ ${plan.down} more`, 'count'));
    lines.push(blankRow(w), legendRow(w), frameBottom(w));
    return lines;
  }

  function enter() {
    if (view.screen === 'sections') {
      view.section = view.index;
      view.index = 0;
      view.screen = 'options';
      invalidate();
      return;
    }
    act(() => configureOption(session, currentSection(), currentOption(), invalidate));
  }

  // `cancel` is answered BEFORE the busy guard: the footer of both screens advertises `esc close`, and
  // an action still in flight keeps running and reports its own outcome through the session, so a
  // closed panel is never a cancelled action. Every later key is dropped while `busy`.
  function handleInput(data) {
    if (view.closed || typeof data !== 'string') return;
    if (isReleaseEvent(data)) return;
    const action = resolveAction(keybindings, data);
    if (action === 'cancel') {
      close();
      return;
    }
    if (view.busy) return;
    if (action === 'up') {
      move(-1);
      return;
    }
    if (action === 'down') {
      move(1);
      return;
    }
    if (action === 'confirm') {
      enter();
      return;
    }
    // The two default keys belong to an option row: on the section screen there is no option to
    // write yet, and a section is not an option.
    if (view.screen !== 'options') return;
    if (action === 'global') {
      act(() => saveDefault(session, currentSection(), currentOption(), 'global'));
      return;
    }
    if (action === 'project') act(() => saveDefault(session, currentSection(), currentOption(), 'project'));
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
  else if (action === ACTIONS[2]) await configureOption(session, section, option, () => {});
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
    // The panel's own probe: OFFLINE, so the HyperFrames branch asks its doctor not to fetch the
    // package. The tools keep calling `readiness.probe(optionId)` with no second argument.
    probe: (optionId) => readiness.probe(optionId, { offline: true }),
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

  // The panel is mounted FIRST (S14): nothing is probed, written or awaited before the person can read
  // it, and a probe that never answers costs a row its word instead of costing the panel its frame.
  // The picker starts the pass itself, from its own mount.
  if (typeof ui.custom === 'function') {
    const answer = await ui.custom((tui, theme, keybindings, done) => createPicker({
      session,
      tui,
      theme,
      keybindings,
      done,
      rowsAvailable: () => overlayRows(tui),
    }));
    return { ok: true, cancelled: answer === null || answer === undefined };
  }

  // A `select` cannot repaint a list between two choices, so this host gets the whole pass — the
  // probes, then the first-run rule — before its first prompt.
  await runReadinessPass(session, () => {});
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
