'use strict';
// T27/T31 (S17, S18, S19, S31a, S31b — image-generation): the ONE picker `/image-generation` mounts,
// built as a pure component: `state + key -> new state / effect` and `render(width) -> lines`, so
// every rule it owns is provable without a TUI. The host contract is the same one the warp views
// use — `{ render(width), handleInput(data), invalidate(), state }` — and the only way out is the
// injected `done(effect)`, called at most once per mount.
//
// SCREENS (S17), opened top to bottom in the `/warp` panel style:
//   entry     exactly TWO focusable rows — `External providers` and `Local models`. The old flat
//             list made the two section HEADINGS focusable; they are not rows any more.
//   external  one row per external provider, carrying its readiness and the model in effect.
//   local     one row per catalog model, carrying `installed` / `not installed` and its size.
//   confirm   (S1) the `Install <model>?` question of one local row, as a page of THIS panel: the
//             facts the caller hands in with the row, esc back to the list, enter to answer it.
// Above them, two header lines (S19): the SELECTED PROVIDER and the SELECTED MODEL. Both are handed
// in by the caller, which reads them with the same resolver the tool uses
// (`lib/image-generation/selection.ts`), so the header can never disagree with what a call would
// use. T31: the provider line also names the SCOPE that supplies it — `provider: codex · project`
// or `· global` — and a resolved (or absent) choice carries no scope suffix. S7: the model line does
// the same for the model's OWN document (`model: gpt-6-astra · project`). A local selection reads
// `provider: local` and the model is that local model's label.
//
// KEYS (S18, S31a, S31b), per screen and exactly as the legend says:
//   entry     ↑/↓ (and j/k) move, enter opens the focused list, esc closes.
//   external  ↑/↓ move, enter opens that provider's model choice when it is READY (T31); enter on a
//             provider that is NOT ready leaves through one `login` effect instead, so the caller
//             can hand the person to Pi's own `/login` (S31b). `d` makes it the GLOBAL default
//             provider, `s` the PROJECT one, esc goes back to the entries.
//   local     ↑/↓ move, enter installs or removes, `d` the global default, `s` the project one, esc
//             back. S1: enter on a row that is NOT installed opens its confirmation page first; enter
//             there answers it and starts the download in this same panel, esc returns to the list.
//   confirm   enter answers the install question, esc back to the local list.
// `d` and `s` ask the injected `canSelect` first. When it says no, the refusal sentence is handed
// to `onRefuse` (a one-line chat notice in the command), NOTHING is written and the panel stays
// open; only a selectable entry leaves through `done`.
//
// Effects `done` receives (`kind` is the discriminator, and `close` is the only cancel):
//   { kind: 'close' }
//   { kind: 'model', id, label }           choose this READY external provider's model
//   { kind: 'login', id, label }           this provider is not connected: hand off to `/login`
//   { kind: 'default', id, label, scope }  make this entry the selected provider (scope `global`
//                                          for `d`, `project` for `s`)
//   { kind: 'refresh', screen }            the local row's install/removal already ran in place:
//                                          mount the panel again on `screen`, ground read fresh
// A `d`/`s` refusal is NOT an effect that leaves: `handleInput` returns it so a suite can read it,
// and the caller's `onRefuse` receives the same sentence.
//
// T36 (S36): `enter` on a local row runs its install or removal through the injected `install(id,
// onProgress)` seam and the panel STAYS MOUNTED, so the block under the list is fed by `update()`
// while the bytes arrive instead of by remounting per tick. While that runs the panel's one key is
// the cancel (`cancelInstall`), the block shows the phase and the bar, and the view settles with the
// `refresh` effect so the caller mounts it again on the same screen with the row's new state. The
// block disappears on every ending — installed, refused, failed or cancelled — because the settle
// clears it. Nothing about the download is read here: the view draws only what `update` is handed.
//
// The module is pure: no fs, no registry, no clock and no timer, and no import of its own beyond the
// shared palette in `lib/tui-paint.js` and the catalog's one byte formatter, and every row line
// arrives already composed. Rendering truncates with an ellipsis and never exceeds the width it is
// given; focus is marked with the monochrome `▸` as well as the theme band, so state is never
// carried by colour alone.

const { stripAnsi } = require('../odd/odd-markdown.ts');
const catalog = require('./local/catalog.ts');
const palette = require('../shared/tui-paint.ts');

// S17's two entries, spelled once for the rows, the titles and the tests.
const EXTERNAL_ENTRY = 'External providers';
const LOCAL_ENTRY = 'Local models';
const PANEL_TITLE = 'Image generation';
const LOCAL_SELECTION_PREFIX = 'local:';

// The heading a screen needs, and the shortest frame worth drawing: top rule, the two header
// lines, the blank before the list, the blank after it, the legend and the bottom rule — plus one
// row of content.
const MIN_WIDTH = 24;
const FIXED_ROWS = 7;

// T36 (S36): the install block. 24 cells, filled in the accent role and empty in the dim one, is the
// shape gentle-shell's own download view draws (`lib/voice-ui.ts`), and the phases are the ones the
// store and its transport really enter — `downloading` while bytes arrive, `verifying` while the
// digest is checked, `publishing` while the `.partial` takes the entry's name.
const PROGRESS_BAR = 24;
const PROGRESS_PHASES = Object.freeze(['downloading', 'verifying', 'publishing']);
const DEFAULT_AVAILABLE_ROWS = 24;
const NO_BINDING = 'That is not an image provider this build knows, so it cannot be the image provider.';

const SCREENS = Object.freeze(['entry', 'external', 'local', 'confirm']);
// T31 (S31a): which document supplies the effective provider. `resolved` (the resolver's own
// choice) and `none` carry no scope suffix in the header.
const SCOPES = Object.freeze(['project', 'global', 'resolved', 'none']);

// T31 (S31a): the footer of each screen, exactly as the legend spells it. `s` is no longer the
// model key — it selects the PROJECT provider — so `d`/`s` now read `d global` / `s project`.
// `priority` decides what a narrow legend drops first, and `esc` always outlives the other tokens.
const LEGENDS = Object.freeze({
  entry: Object.freeze([
    Object.freeze({ key: '↑↓', text: '↑↓ move', short: '↑↓', priority: 60 }),
    Object.freeze({ key: 'enter', text: 'enter open', short: 'enter', priority: 50 }),
    Object.freeze({ key: 'esc', text: 'esc close', short: 'esc close', priority: 80 }),
  ]),
  external: Object.freeze([
    Object.freeze({ key: '↑↓', text: '↑↓ move', short: '↑↓', priority: 60 }),
    Object.freeze({ key: 'enter', text: 'enter model', short: 'enter', priority: 50 }),
    Object.freeze({ key: 'd', text: 'd global', short: 'd global', priority: 40 }),
    Object.freeze({ key: 's', text: 's project', short: 's project', priority: 30 }),
    Object.freeze({ key: 'esc', text: 'esc back', short: 'esc back', priority: 70 }),
  ]),
  local: Object.freeze([
    Object.freeze({ key: '↑↓', text: '↑↓ move', short: '↑↓', priority: 60 }),
    Object.freeze({ key: 'enter', text: 'enter install/remove', short: 'enter', priority: 50 }),
    Object.freeze({ key: 'd', text: 'd global', short: 'd global', priority: 40 }),
    Object.freeze({ key: 's', text: 's project', short: 's project', priority: 30 }),
    Object.freeze({ key: 'esc', text: 'esc back', short: 'esc back', priority: 70 }),
  ]),
  // S1: the confirmation page offers exactly the two keys it honours.
  confirm: Object.freeze([
    Object.freeze({ key: 'enter', text: 'enter install', short: 'enter', priority: 50 }),
    Object.freeze({ key: 'esc', text: 'esc back', short: 'esc back', priority: 80 }),
  ]),
});

// T36 (S36): while a local install runs, `esc` is the cancel and no other key acts, so the legend
// says exactly that one key.
const CANCEL_LEGEND = Object.freeze([
  Object.freeze({ key: 'esc', text: 'esc cancel', short: 'esc cancel', priority: 80 }),
]);

const EMPTY_LINES = Object.freeze({
  external: '(no external providers)',
  local: '(no local models)',
});

const UNAVAILABLE_LINES = Object.freeze({
  external: '(external providers unavailable)',
  local: '(local models unavailable)',
});

// Raw fallbacks for the keys this view binds, mirroring the sequences pi-tui's matcher accepts, so
// the panel stays drivable when the injected helper module failed to load.
const RAW_KEY_BYTES = Object.freeze({
  escape: ['\u001b'],
  'ctrl+c': ['\u0003'],
  enter: ['\r', '\n'],
  return: ['\r', '\n'],
  up: ['\u001b[A'],
  down: ['\u001b[B'],
  j: ['j'],
  k: ['k'],
  s: ['s'],
  d: ['d'],
});

function measure(helpers, text) {
  try {
    if (helpers && typeof helpers.visibleWidth === 'function') {
      const size = Number(helpers.visibleWidth(text));
      if (Number.isFinite(size)) return size;
    }
  } catch {
    // Fall through to the ANSI-stripped codepoint count.
  }
  return [...stripAnsi(text)].length;
}

// S19: truncate with an ellipsis rather than wrap, and never past the width given.
function fit(helpers, text, width) {
  const clean = String(text).split('\n')[0] ?? '';
  if (measure(helpers, clean) <= width) return clean;
  try {
    if (helpers && typeof helpers.truncateToWidth === 'function') {
      const cut = helpers.truncateToWidth(clean, width, '…');
      if (typeof cut === 'string') return cut;
    }
  } catch {
    // Fall through to the plain slice.
  }
  const chars = [...clean];
  return chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join('')}…` : clean;
}

function pad(helpers, text, width) {
  const clipped = fit(helpers, text, width);
  return clipped + ' '.repeat(Math.max(0, width - measure(helpers, clipped)));
}

function keyMatches(helpers, data, names) {
  for (const name of names) {
    try {
      if (helpers && typeof helpers.matchesKey === 'function' && helpers.matchesKey(data, name)) return true;
    } catch {
      // A hostile matcher falls through to the raw sequence.
    }
    const raw = RAW_KEY_BYTES[name];
    if (raw !== undefined && raw.includes(data)) return true;
  }
  return false;
}

function isKeyRelease(helpers, data) {
  try {
    if (helpers && typeof helpers.isKeyRelease === 'function') return helpers.isKeyRelease(data) === true;
  } catch {
    // A hostile helper never claims a release.
  }
  return false;
}

function isRow(value) {
  return value !== null && typeof value === 'object' && typeof value.id === 'string' && value.id.length > 0;
}

function rowLine(row) {
  return typeof row.line === 'string' ? row.line : row.id;
}

function plural(count, singular, many) {
  return count === 1 ? singular : many;
}

// A positive figure, or `null` when the value is not one. Zero is a real byte count and a real
// progress, so it is read separately from "no figure at all".
function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function byteCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

// The catalog's one byte vocabulary, and the one value it has no word for: a download that has not
// written a byte yet is `0 B`, never `unknown`.
function bytesText(bytes) {
  return bytes > 0 ? catalog.formatBytes(bytes) : '0 B';
}

function percentOfFraction(received, total) {
  if (!(total > 0)) return 0;
  return Math.min(100, Math.max(0, Math.floor((received * 100) / total)));
}

// What one progress report means to the block: the phase, the component being fetched, its own
// bytes and the whole set's. A report this view cannot read — no phase it knows, no component to
// name — is not drawn at all, so the block never states a phase the code does not enter.
function progressOf(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  if (!PROGRESS_PHASES.includes(raw.phase)) return null;
  const label = typeof raw.label === 'string' && raw.label !== ''
    ? raw.label
    : (typeof raw.file === 'string' ? raw.file : '');
  if (label === '') return null;
  const components = positiveNumber(raw.components);
  return {
    phase: raw.phase,
    label,
    receivedBytes: byteCount(raw.receivedBytes),
    totalBytes: positiveNumber(raw.totalBytes),
    overallReceivedBytes: byteCount(raw.overallReceivedBytes),
    overallTotalBytes: positiveNumber(raw.overallTotalBytes),
    components: components === null ? 1 : Math.floor(components),
  };
}

// The monochrome focus mark plus the row's own plain text; the band is added by `frameRow`.
function rowText(row, focused) {
  return `${focused ? '▸ ' : '  '}${rowLine(row)}`;
}

// The fallback readiness rule, used only when a caller supplies no `canSelect`: an external entry
// is selectable when it is ready, and a local one when it is installed. Production always passes
// `selection.canSelect`, which also requires the local runtime binding.
function defaultCanSelect(externals, locals, id) {
  if (typeof id !== 'string' || id.length === 0) return { ok: false, message: NO_BINDING };
  if (id.startsWith(LOCAL_SELECTION_PREFIX)) {
    const localId = id.slice(LOCAL_SELECTION_PREFIX.length);
    const row = (locals || []).find((entry) => entry.id === localId);
    if (row !== undefined && row.installed === true) return { ok: true };
    const label = row === undefined ? localId : (row.label || localId);
    return { ok: false, message: `${label} is not installed, so it cannot be the image provider.` };
  }
  const row = (externals || []).find((entry) => entry.id === id);
  if (row === undefined) return { ok: false, message: NO_BINDING };
  if (row.ready === true) return { ok: true };
  return { ok: false, message: `${row.label || id} is not connected, so it cannot be the image provider.` };
}

// What the caller hands in: the rows it read, the two header values it resolved, the two install
// seams and the one way out. Every field is optional and each is checked before it is used, so a
// caller that supplies a half of one gets the default rather than a failure.
interface ImagePickerViewOptions {
  externals?: any;
  locals?: any;
  localsUnreadable?: any;
  selectedProvider?: any;
  selectedScope?: any;
  screen?: any;
  rowsAvailable?: any;
  // The host's own: the theme, its measurement helpers and the repaint callback.
  helpers?: any;
  theme?: any;
  requestRender?: any;
  // The caller's seams: the selectability rule, the refusal sink, the install pair and the exit.
  canSelect?: any;
  onRefuse?: any;
  done?: any;
  install?: any;
  cancelInstall?: any;
}

function createImagePickerView(options: ImagePickerViewOptions = {}) {
  const opts: ImagePickerViewOptions = options !== null && typeof options === 'object' ? options : {};
  const externals = Array.isArray(opts.externals) ? opts.externals.filter(isRow) : null;
  const locals = Array.isArray(opts.locals) ? opts.locals.filter(isRow) : null;
  const localsUnreadable = opts.localsUnreadable === true;
  const selectedProvider = typeof opts.selectedProvider === 'string' ? opts.selectedProvider : '';
  const selectedScope = SCOPES.includes(opts.selectedScope)
    ? opts.selectedScope
    : (selectedProvider === '' ? 'none' : 'resolved');
  const helpers = opts.helpers !== null && typeof opts.helpers === 'object' ? opts.helpers : null;
  const theme = opts.theme !== null && typeof opts.theme === 'object' ? opts.theme : null;
  const canSelect = typeof opts.canSelect === 'function'
    ? opts.canSelect
    : (id) => defaultCanSelect(externals, locals, id);
  const onRefuse = typeof opts.onRefuse === 'function' ? opts.onRefuse : null;
  const requestRender = typeof opts.requestRender === 'function' ? opts.requestRender : null;
  const rawDone = typeof opts.done === 'function' ? opts.done : () => {};
  let settled = false;

  const install = typeof opts.install === 'function' ? opts.install : null;
  const cancelInstall = typeof opts.cancelInstall === 'function' ? opts.cancelInstall : null;

  const state = {
    screen: SCREENS.includes(opts.screen) ? opts.screen : 'entry',
    cursor: 0,
    // T36 (S36): the last progress report while a local row's install runs, and whether one runs.
    progress: null,
    installing: false,
    // S1: the local row whose install question is on screen, with the facts the caller handed in.
    confirm: null,
  };

  function finish(effect) {
    if (settled) return;
    settled = true;
    rawDone(effect);
  }

  function requestPaint() {
    if (requestRender === null) return;
    try {
      requestRender();
    } catch {
      // A repaint failure never breaks navigation.
    }
  }

  function availableRows() {
    let raw;
    try {
      raw = typeof opts.rowsAvailable === 'function' ? opts.rowsAvailable() : opts.rowsAvailable;
    } catch {
      return 0;
    }
    const rows = Math.floor(Number(raw));
    if (Number.isFinite(rows) && rows > 0) return rows;
    return DEFAULT_AVAILABLE_ROWS;
  }

  function entryRows() {
    return [
      { id: 'external', line: EXTERNAL_ENTRY },
      { id: 'local', line: LOCAL_ENTRY },
    ];
  }

  function rowsOf(screen) {
    if (screen === 'external') return externals === null ? [] : externals;
    if (screen === 'local') return locals === null ? [] : locals;
    // S1: a confirmation line is drawn like a row, and none of them is focusable.
    if (screen === 'confirm') {
      const pending = state.confirm;
      if (pending === null) return [];
      return pending.lines.map((line, index) => ({ id: `confirmation-${index}`, line }));
    }
    return entryRows();
  }

  function screenRows() {
    return rowsOf(state.screen);
  }

  function isUnavailable() {
    if (state.screen === 'external') return externals === null;
    if (state.screen === 'local') return locals === null || localsUnreadable;
    return false;
  }

  function localLabel(id) {
    const row = (locals || []).find((entry) => entry.id === id);
    if (row !== undefined && typeof row.label === 'string' && row.label.length > 0) return row.label;
    return id;
  }

  // S19/T31/S7: the two header lines. `provider: none` / `model: none` when nothing is selected,
  // `local` for a local model's provider half, and the id the tool and the settings document use for
  // an external one. Each half names the SCOPE of its own document (`· project` or `· global`), so a
  // provider stored for the project and a model stored globally read as exactly that; a resolved,
  // absent or unstored choice carries no suffix. Both halves are handed in by the caller from the
  // same read the tool performs.
  function headerValues() {
    if (selectedProvider === '') return { provider: 'none', model: 'none' };
    const scope = selectedScope === 'project' || selectedScope === 'global' ? ` · ${selectedScope}` : '';
    if (selectedProvider.startsWith(LOCAL_SELECTION_PREFIX)) {
      // S7: a local selection has ONE document for both halves, so both halves name that same scope.
      return {
        provider: `local${scope}`,
        model: `${localLabel(selectedProvider.slice(LOCAL_SELECTION_PREFIX.length))}${scope}`,
      };
    }
    const entry = (externals || []).find((row) => row.id === selectedProvider);
    if (entry === undefined || typeof entry.model !== 'string' || entry.model.length === 0) {
      return { provider: `${selectedProvider}${scope}`, model: 'none' };
    }
    const modelScope = entry.modelScope === 'project' || entry.modelScope === 'global' ? ` · ${entry.modelScope}` : '';
    return { provider: `${selectedProvider}${scope}`, model: `${entry.model}${modelScope}` };
  }

  // S8: the root title is the panel's name and nothing else — its two entries are not "sections".
  // Each sub-panel counts what it lists, and the confirmation page names the question it asks.
  function title() {
    if (state.screen === 'confirm') {
      const pending = state.confirm;
      return `${PANEL_TITLE} · Install ${pending === null ? '' : pending.label}?`;
    }
    if (state.screen === 'external') {
      const count = (externals === null ? 0 : externals.length);
      return `${PANEL_TITLE} · ${count} ${plural(count, 'provider', 'providers')}`;
    }
    if (state.screen === 'local') {
      const count = (locals === null ? 0 : locals.length);
      return `${PANEL_TITLE} · ${count} ${plural(count, 'local model', 'local models')}`;
    }
    return PANEL_TITLE;
  }

  function move(delta) {
    const rows = screenRows();
    if (rows.length === 0) return;
    state.cursor = Math.min(rows.length - 1, Math.max(0, state.cursor + delta));
    requestPaint();
  }

  function focusedRow() {
    const rows = screenRows();
    if (rows.length === 0) return null;
    const index = Math.min(Math.max(0, state.cursor), rows.length - 1);
    return rows[index];
  }

  function openFocused() {
    const row = focusedRow();
    if (row === null || state.screen !== 'entry') return;
    if (row.id !== 'external' && row.id !== 'local') return;
    state.screen = row.id;
    state.cursor = 0;
    requestPaint();
  }

  function chooseModel() {
    if (state.screen !== 'external') return undefined;
    const row = focusedRow();
    if (row === null) return undefined;
    const effect = { kind: 'model', id: row.id, label: row.label || row.id };
    finish(effect);
    return effect;
  }

  // S31b: a provider that is NOT ready cannot open a model choice — the person needs the login
  // first. The panel closes and the caller prefills Pi's own `/login` for this provider.
  function handOffToLogin() {
    if (state.screen !== 'external') return undefined;
    const row = focusedRow();
    if (row === null) return undefined;
    const effect = { kind: 'login', id: row.id, label: row.label || row.id };
    finish(effect);
    return effect;
  }

  // T31: enter on a READY provider opens its model choice, exactly as before; on one that is not
  // connected it hands off to the login instead.
  function enterExternal() {
    const row = focusedRow();
    if (row === null) return undefined;
    return row.ready === true ? chooseModel() : handOffToLogin();
  }

  // T36 (S36): the latest progress report, handed in by the caller while the download runs. It only
  // replaces state and asks for a repaint: nothing is read, probed or re-listed here.
  function update(progress) {
    if (settled) return;
    const next = progressOf(progress);
    if (next === null) return;
    state.progress = next;
    requestPaint();
  }

  // T36 (S36): enter on a local row runs the install (or the removal) IN the panel, through the
  // caller's own seam, so the block can be fed while the bytes arrive. The seam's answer is the
  // only thing that ends it, and it ends on one path: clear the block and settle with `refresh`,
  // so the caller mounts the panel again with the ground read fresh and the row telling the truth.
  // S1: a row whose confirmation THIS panel answered says so, so the caller does not draw that
  // question a second time behind the panel.
  function runLocal(row, confirmed?) {
    if (install === null || state.installing) return;
    state.installing = true;
    requestPaint();
    let started;
    try {
      started = install(row.id, update, confirmed === true ? { confirmed: true } : undefined);
    } catch {
      started = null;
    }
    const settle = () => {
      state.installing = false;
      state.progress = null;
      requestPaint();
      finish({ kind: 'refresh', screen: state.screen });
    };
    Promise.resolve(started).then(settle, settle);
  }

  // S1: the install question of one local row, as a page of this panel. The facts travel WITH the
  // row (the caller composes them from the catalog), so this module still reads nothing.
  function openConfirmation(row) {
    const lines = Array.isArray(row.confirmation)
      ? row.confirmation.filter((line) => typeof line === 'string' && line !== '')
      : [];
    if (lines.length === 0) {
      // A caller that supplies no facts keeps the seam it had: the install runs without a page.
      runLocal(row);
      return;
    }
    state.confirm = {
      id: row.id,
      label: typeof row.label === 'string' && row.label !== '' ? row.label : row.id,
      lines,
    };
    state.screen = 'confirm';
    // The cursor stays where the list was, so the page comes back to the row it asked about.
    requestPaint();
  }

  function closeConfirmation() {
    state.confirm = null;
    state.screen = 'local';
    requestPaint();
  }

  function acceptConfirmation() {
    const pending = state.confirm;
    if (pending === null) return;
    const row = (locals || []).find((entry) => entry.id === pending.id);
    state.confirm = null;
    state.screen = 'local';
    if (row === undefined) {
      requestPaint();
      return;
    }
    runLocal(row, true);
  }

  function handleConfirmation(data) {
    if (keyMatches(helpers, data, ['escape', 'ctrl+c'])) {
      closeConfirmation();
      return undefined;
    }
    if (keyMatches(helpers, data, ['enter', 'return'])) acceptConfirmation();
    return undefined;
  }

  // The ONE cancel path the block offers, and the only key that acts while an install runs.
  function cancel() {
    if (cancelInstall === null) return;
    try {
      cancelInstall();
    } catch {
      // A cancel that cannot be delivered never closes the panel by itself.
    }
    requestPaint();
  }

  // S18/S31a: `d` makes the focused entry the GLOBAL default provider and `s` the PROJECT one,
  // each only when it is ready or installed. Otherwise the refusal sentence is posted through
  // `onRefuse` as a one-line notice and NOTHING changes — no effect leaves, so the caller cannot
  // write a provider it was refused.
  function makeDefault(scope) {
    const row = focusedRow();
    if (row === null) return undefined;
    const id = state.screen === 'local' ? `${LOCAL_SELECTION_PREFIX}${row.id}` : row.id;
    let verdict;
    try {
      verdict = canSelect(id);
    } catch {
      verdict = { ok: false, message: '' };
    }
    if (verdict === null || typeof verdict !== 'object' || verdict.ok !== true) {
      const message = verdict !== null && typeof verdict === 'object' && typeof verdict.message === 'string'
        ? verdict.message
        : '';
      if (message.length > 0 && onRefuse !== null) {
        try {
          onRefuse(message);
        } catch {
          // A notice that cannot be posted never changes the outcome.
        }
      }
      requestPaint();
      return { kind: 'refuse', id, message };
    }
    const effect = { kind: 'default', id, label: row.label || row.id, scope };
    finish(effect);
    return effect;
  }

  function handleEntry(data) {
    if (keyMatches(helpers, data, ['escape', 'ctrl+c'])) {
      finish({ kind: 'close' });
      return undefined;
    }
    if (keyMatches(helpers, data, ['enter', 'return'])) {
      openFocused();
      return undefined;
    }
    if (keyMatches(helpers, data, ['up', 'k'])) move(-1);
    else if (keyMatches(helpers, data, ['down', 'j'])) move(1);
    return undefined;
  }

  function handleList(data) {
    if (keyMatches(helpers, data, ['escape', 'ctrl+c'])) {
      state.screen = 'entry';
      state.cursor = 0;
      requestPaint();
      return undefined;
    }
    if (keyMatches(helpers, data, ['d'])) return makeDefault('global');
    if (keyMatches(helpers, data, ['s'])) return makeDefault('project');
    if (state.screen === 'external' && keyMatches(helpers, data, ['enter', 'return'])) {
      return enterExternal();
    }
    if (state.screen === 'local' && keyMatches(helpers, data, ['enter', 'return'])) {
      const row = focusedRow();
      if (row !== null) {
        // S1: a model that is not installed asks first, in this panel; an installed one keeps the
        // removal question it has always had.
        if (row.installed === true) runLocal(row);
        else openConfirmation(row);
      }
      return undefined;
    }
    if (keyMatches(helpers, data, ['up', 'k'])) move(-1);
    else if (keyMatches(helpers, data, ['down', 'j'])) move(1);
    return undefined;
  }

  function handleInput(data) {
    if (settled) return undefined;
    if (isKeyRelease(helpers, data)) return undefined;
    // While a local install runs, `esc` (and the interrupt it shares a byte with) is the cancel and
    // every other key does nothing: `d`, `s` and the arrows cannot act on a list it is still filling.
    if (state.installing) {
      if (keyMatches(helpers, data, ['escape', 'ctrl+c'])) cancel();
      return undefined;
    }
    if (state.screen === 'confirm') return handleConfirmation(data);
    return state.screen === 'entry' ? handleEntry(data) : handleList(data);
  }

  function border(text) {
    return palette.paint(theme, 'border', text);
  }

  function frameTop(width, titleText) {
    const shown = fit(helpers, titleText, Math.max(1, width - 11));
    const left = `${border('╭─')} ${palette.title(theme, shown)} `;
    const right = ` ${palette.key(theme, 'esc')} ${border('─╮')}`;
    const fill = Math.max(0, width - measure(helpers, left) - measure(helpers, right));
    return `${left}${border('─'.repeat(fill))}${right}`;
  }

  function frameBottom(width) {
    return border(`╰${'─'.repeat(Math.max(0, width - 2))}╯`);
  }

  // The framed body of one row, already clipped and padded to the frame's inner width.
  function rowBody(width, text) {
    return pad(helpers, text, Math.max(1, width - 4));
  }

  function frameRow(width, text, kind?, focused?) {
    const padded = rowBody(width, text);
    const body = focused === true ? palette.highlight(theme, padded, true) : palette.paint(theme, kind || 'value', padded);
    return `${border('│')} ${body} ${border('│')}`;
  }

  // T36 (S36): a row whose own roles are already decided — the bar paints its filled and empty cells
  // itself — so the frame must not paint over them.
  function blockRow(width, text) {
    return `${border('│')} ${rowBody(width, text)} ${border('│')}`;
  }

  // Which numbers the block states, and the smallest honest answer when it cannot: the whole set's
  // received/total for an entry of several components once the set's total is known, else this
  // component's own, else no fraction at all (bytes only).
  function fractionOf(progress) {
    if (progress.components > 1 && progress.overallTotalBytes !== null) {
      return { received: progress.overallReceivedBytes, total: progress.overallTotalBytes };
    }
    if (progress.totalBytes !== null) return { received: progress.receivedBytes, total: progress.totalBytes };
    return null;
  }

  // T36 (S36): the block itself — one line naming the phase and the component being fetched, and,
  // when there is a total to divide by, the 24-cell bar under it. A source that declared no length
  // gets no percentage and no bar: nothing here invents a denominator.
  function progressBlock(width) {
    const progress = state.progress;
    if (progress === null) return [];
    const fraction = fractionOf(progress);
    const percent = fraction === null ? '' : `${percentOfFraction(fraction.received, fraction.total)}%`;
    const detail = fraction === null
      ? `${bytesText(progress.overallReceivedBytes)} downloaded`
      : `${bytesText(fraction.received)} of ${bytesText(fraction.total)} · ${percent}`;
    const mark = progress.phase === 'downloading' ? '↓ ' : '';
    const phase = progress.phase === 'downloading' ? '' : ` · ${progress.phase}`;
    const lines = [blockRow(width, palette.paint(theme, 'value', `${mark}${progress.label} · ${detail}${phase}`))];
    if (fraction === null) return lines;
    const ratio = Math.min(1, Math.max(0, fraction.received / fraction.total));
    const filled = Math.round(ratio * PROGRESS_BAR);
    const bar = `${palette.paint(theme, 'accent', '█'.repeat(filled))}${palette.paint(theme, 'dim', '░'.repeat(PROGRESS_BAR - filled))}`;
    lines.push(blockRow(width, `${bar} ${percent}`));
    return lines;
  }

  function headerRow(width, label, value) {
    return frameRow(width, `${palette.label(theme, label)}${palette.value(theme, value)}`, null);
  }

  function legendRow(width, entries) {
    return frameRow(width, palette.legendRow(theme, entries, Math.max(1, width - 4), (text) => measure(helpers, text)), null);
  }

  function legendFor() {
    if (state.installing) return CANCEL_LEGEND;
    return LEGENDS[state.screen] || LEGENDS.entry;
  }

  // The visible window follows the cursor one row at a time; the hidden counts are fixed text and
  // never rows of the list, so the cursor cannot land on them.
  function windowStart(cursor, visible, total) {
    if (total <= visible) return 0;
    if (cursor < visible) return 0;
    return Math.min(cursor - visible + 1, Math.max(0, total - visible));
  }

  function listPlan(maxRows, extraRows) {
    const rows = screenRows();
    const total = rows.length;
    const unavailable = isUnavailable();
    const area = Math.max(0, maxRows - FIXED_ROWS - Math.max(0, extraRows));
    if (unavailable) {
      const line = UNAVAILABLE_LINES[state.screen] || '';
      return { rows, start: 0, shown: [], up: 0, down: 0, empty: line, cursor: 0 };
    }
    if (total === 0) {
      const line = EMPTY_LINES[state.screen] || '';
      return { rows, start: 0, shown: [], up: 0, down: 0, empty: line, cursor: 0 };
    }
    const cursor = state.screen === 'confirm'
      ? -1 // S1: a confirmation line is not a row a person selects, so none carries the mark.
      : Math.min(Math.max(0, state.cursor), total - 1);
    let visible = Math.min(Math.max(1, area), total);
    for (let step = 0; step < 4; step += 1) {
      const start = windowStart(cursor, visible, total);
      const lines = (start > 0 ? 1 : 0) + (start + visible < total ? 1 : 0);
      const next = Math.max(1, Math.min(total, area - lines));
      if (next === visible) break;
      visible = next;
    }
    const start = windowStart(cursor, visible, total);
    return {
      rows,
      start,
      shown: rows.slice(start, start + visible),
      up: start,
      down: Math.max(0, total - (start + visible)),
      empty: '',
      cursor,
    };
  }

  function render(width) {
    const w = Math.floor(Number(width));
    if (!Number.isFinite(w) || w <= 0) return [];
    const maxRows = availableRows();
    const block = w < MIN_WIDTH ? [] : progressBlock(w);
    if (w < MIN_WIDTH || maxRows < FIXED_ROWS + 1 + block.length) {
      return [pad(helpers, fit(helpers, 'Image generation — enlarge the terminal', w), w)];
    }
    const plan = listPlan(maxRows, block.length);
    const header = headerValues();
    const lines = [
      frameTop(w, title()),
      headerRow(w, 'provider: ', header.provider),
      headerRow(w, 'model: ', header.model),
      frameRow(w, ''),
    ];
    if (plan.empty !== '') {
      lines.push(frameRow(w, plan.empty, 'count'));
    } else {
      if (plan.up > 0) lines.push(frameRow(w, `↑ ${plan.up} more`, 'count'));
      plan.shown.forEach((row, offset) => {
        const focused = plan.start + offset === plan.cursor;
        lines.push(frameRow(w, rowText(row, focused), null, focused));
      });
      if (plan.down > 0) lines.push(frameRow(w, `↓ ${plan.down} more`, 'count'));
    }
    lines.push(frameRow(w, ''));
    for (const line of block) lines.push(line);
    lines.push(legendRow(w, legendFor()));
    lines.push(frameBottom(w));
    return lines;
  }

  function invalidate() {}

  return { render, handleInput, invalidate, update, state };
}

module.exports = {
  createImagePickerView,
  defaultCanSelect,
  EXTERNAL_ENTRY,
  FIXED_ROWS,
  LEGENDS,
  LOCAL_ENTRY,
  LOCAL_SELECTION_PREFIX,
  MIN_WIDTH,
  NO_BINDING,
  PANEL_TITLE,
};
