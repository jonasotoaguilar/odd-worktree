'use strict';
// T12 (S9, S10, S13), T27 (S17, S18, S19) and T31 (S31a, S31b — image-generation):
// `/image-generation`, one command that opens a TWO-ENTRY picker and, inside each entry, its own list.
//
// The screens (T27, S17): the entry screen has exactly two focusable rows — `External providers`
// and `Local models`; the old flat list's section HEADINGS were focusable rows and are not rows
// any more. Above every screen ride the two header lines S19 asks for — the SELECTED provider and
// the SELECTED model, resolved with the same `selection.js` call the tool makes, so the header can
// never disagree with what a call would use — and below it the legend. T31 adds the SCOPE that
// supplies the provider to the first header line (`provider: codex · project`). The panel itself is
// the pure `lib/image-generation/picker-view.js`, mounted through `ctx.ui.custom` in the `/warp`
// panel style; a host without `ctx.ui.custom` gets the same two levels through `ctx.ui.select`, with
// one explicit `Use as image provider: <label>` row per provider, so the capability is never lost.
//
// Inside the external list:
//   - enter opens that READY provider's MODEL list (and its effort values, offered only when that
//     model reports them in Pi's own metadata: `reasoning` + `thinkingLevelMap`, with the one
//     `default` entry when it does not). The choice is written under THAT provider's own keys
//     (`<provider>Model`, `<provider>Effort`, T26), so one provider's pick never touches another's or
//     the selection. Both choices are collected before either write, so a cancel anywhere writes
//     nothing.
//   - enter on a provider that is NOT ready closes the panel and hands the person to Pi's own
//     `/login` (S31b): the editor is prefilled with `/login <id>` through `ctx.ui.setEditorText` and
//     ONE fixed notice says which command to type. This package never writes a credential.
//   - `d` makes the focused provider the GLOBAL default and `s` the PROJECT one (S31a), each only
//     when it is ready; otherwise `selection.js`' fixed refusal sentence is posted as one line in the
//     chat and nothing changes. The project write needs a trusted project: untrusted (or unwritable)
//     posts one fixed sentence and writes nothing.
// Inside the local list:
//   - enter installs a not-installed model: the confirmation states the download size, the
//     estimated RAM (and that it is an estimate), the format, the family and the licence — saying
//     so explicitly when the licence is NON-COMMERCIAL — and only then does the download start,
//     through the shipped HTTPS transport (`local/download.js`), with progress and one cancel path
//     (Escape). An installed row offers removal after a confirmation that names the file and its
//     size. T36 (S36): the install runs INSIDE the mounted panel — `chooseLocal` through the view's
//     `install` seam — so the block under the list shows the component being fetched, its bytes, the
//     set's total and the phase the store really reports (`downloading`, `verifying`, `publishing`),
//     Escape cancels it from either the panel or the terminal, and the panel is mounted again with
//     the row's new state only after the install ends.
//   - T35 (S35): when the native runtime binding does not resolve, that same confirmation carries
//     ONE more line, `Runtime: missing · installs with the model`, and confirming installs
//     `stable-diffusion-cpp-node-api@0.15.0` ONCE into `<agent dir>/npm` (`local/runtime-install.js`,
//     a fixed argv with no shell) BEFORE a byte of weights. A runtime that cannot be installed —
//     no npm, a failed install, a binding that still does not resolve — downloads NOTHING, leaves
//     the entry not installed, and posts ONE fixed sentence naming the manual command.
//   - `d` makes it the global default provider when it is installed and this build has the runtime
//     binding, `s` the project one under the same rule; otherwise the refusal sentence is posted
//     and nothing changes.
//
// What it never does:
// - Write the settings document wholesale. The one write is `settings.writeImageSetting`, the
//   byte-preserving single-key splice, on Pi's own documents — global `<agent dir>/settings.json`,
//   project `<cwd>/.pi/settings.json` only when Pi trusts the project — and the block, its keys and
//   their validation stay that module's, and so does every refusal.
// - Resolve a credential or reach the network for a status. Readiness is `providers`'s local-only
//   read; the download is the store's injected transport, which this command ships (the registered
//   command hands over the platform fetch), and a build that hands over no transport at all
//   downloads nothing and says so.
// - Print a raw path, an OS message or a stack. Every failure is one fixed sentence; the store's
//   own fixed sentences are its refusals, and its one code with no sentence falls back to ours.
//
// The seams are parameters so a suite never touches the person's disk, network or account:
// `ui`, `registry`, `ctx`, `env`, `catalog`, `transport`, `fetchImpl`, `modelsRoot`, `document`,
// `fs`.

const path = require('node:path');

const providers = require('./providers/index.js');
const settings = require('./settings.js');
const subscription = require('./subscription.js');
const catalog = require('./local/catalog.js');
const download = require('./local/download.js');
const runtimeInstall = require('./local/runtime-install.js');
const store = require('./local/store.js');
const selection = require('./selection.js');
const picker = require('./picker-view.js');

// S17: the two entries of the entry screen (spelled once in the view) and the one cancel line.
const EXTERNAL_HEADER = picker.EXTERNAL_ENTRY;
const LOCAL_HEADER = picker.LOCAL_ENTRY;
const PICKER_TITLE = picker.PANEL_TITLE;
const CANCEL = 'Cancel';
// The select fallback's explicit row per provider, and its way back to the two entries.
const USE_AS = 'Use as image provider: ';
const BACK = 'Back';
// The one selected provider lives in this key (T26); everything else is per provider.
const SELECTED_PROVIDER_KEY = 'provider';
// The overlay geometry of the `/warp` panel: bottom-anchored, full width, at most 24 rows.
const PICKER_OVERLAY = Object.freeze({
  overlay: true,
  overlayOptions: Object.freeze({ anchor: 'bottom-center', width: '100%', margin: 0, maxHeight: 24 }),
});
const OVERLAY_MAX_ROWS = 24;

// S13: `codex` is the subscription provider, not `openai`; its credential and its model list are
// the account login's. `CODEX_ASTRA_MODEL` is the astra default S13 names — the id the subscription
// transport itself asks the backend for, imported from that module so there is one spelling of it —
// and it is only ever a DEFAULT: the ids offered come from Pi, and an id that is not listed in Pi's
// catalog is never offered.
const CODEX_PROVIDER = providers.SUBSCRIPTION_PROVIDER_ID;
const CODEX_SELECTION = providers.SUBSCRIPTION_SELECTION_ID;
const CODEX_LABEL = 'Codex (ChatGPT subscription)';
const CODEX_ASTRA_MODEL = subscription.RESPONSE_MODEL;

// The effort values Pi's own model metadata can carry, in Pi's order. A model that reports none
// is offered this one entry, which is never written: `effort` holds a real level or nothing.
const EFFORT_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const EFFORT_DEFAULT = 'default';

// The settings document the choice is written into: Pi's own global one.
const SETTINGS_DOCUMENT = 'global';
// T31 (S31a): `s` writes the project document, which exists for Pi only when it trusts the project,
// and `d` the global one. The scope an effect carries decides which.
const PROJECT_DOCUMENT = 'project';
const GLOBAL_SCOPE = 'global';
const PROJECT_SCOPE = 'project';
// The one login hand-off (S31b): this package prefills Pi's own command; it never runs the login.
const LOGIN_COMMAND = '/login ';
// One key at a time, and one model (and effort) PER PROVIDER: T26 replaces the single
// provider-qualified `model` with `<provider>Model` and `<provider>Effort`, so a pick for one
// provider never overwrites another provider's model and never changes the selected provider.
function modelKey(entry) {
  return settings.modelKeyFor(entry.id);
}

function effortKey(entry) {
  return settings.effortKeyFor(entry.id);
}

// The footer status line the download reports through, and the ONE key that cancels it.
const STATUS_KEY = 'image-generation';
const ESCAPE = '\u001b';

const DESCRIPTION = "Choose the image model: Pi's external providers with their readiness and model, or a local model to install or remove; d saves the global default, s saves the project provider";

const MESSAGES = Object.freeze({
  arguments: 'image-generation takes no argument. Nothing was changed.',
  not_ready: 'Pi holds no usable credential for it, so this provider cannot generate images. Nothing was changed.',
  no_models: 'lists no models in Pi, so there is nothing to choose. Nothing was changed.',
  local_unreadable: 'image-generation could not read the local model directory, so local models are not shown.',
  write_failed: "The choice could not be saved in Pi's image settings document.",
  project_refused: 'This project is not trusted by Pi, so the image provider cannot be saved for it: use d for the global default or trust the project first.',
  no_transport: 'image-generation cannot download that model: this build has no download transport. Nothing was downloaded.',
  runtime_missing: 'Runtime: missing · installs with the model',
  download_cancelled: 'The download was cancelled; nothing was installed.',
  install_failed: 'The local model could not be installed; nothing was installed.',
  remove_failed: 'The local model could not be removed; nothing was removed.',
  picker_failed: 'image-generation could not show its picker: the host failed to draw the dialog. Nothing was changed.',
});

function isNonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Every UI call is optional-call and answered from here, so a dead or partial UI never turns a
// report into a throw and never becomes a second failure path.
function notify(ui, text, level) {
  if (!ui || typeof ui.notify !== 'function') return;
  try {
    if (level === undefined) ui.notify(text);
    else ui.notify(text, level);
  } catch {
    // A UI that throws is not a failed command.
  }
}

function setStatus(ui, text) {
  if (!ui || typeof ui.setStatus !== 'function') return;
  try {
    ui.setStatus(STATUS_KEY, text);
  } catch {
    // Progress is best effort; it never decides the outcome.
  }
}

// --- the external section ---------------------------------------------------------------

// Pi's catalog for one provider. A registry that throws or returns nothing yields no models.
function listedModels(registry, providerId) {
  if (!registry || typeof registry !== 'object') return [];
  const read = (call) => {
    try {
      const value = call();
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  };
  if (typeof registry.getModels === 'function') {
    const models = read(() => registry.getModels(providerId));
    if (models.length > 0) return models;
  }
  if (typeof registry.getModelsOfType === 'function') return read(() => registry.getModelsOfType('chat', providerId));
  return [];
}

// The effort values a model REPORTS, from Pi's own metadata: the levels its `thinkingLevelMap`
// maps to something, in Pi's order. A model that is not a reasoning model reports none, and so
// does one with no map; neither is guessed at.
function effortValuesOf(model) {
  if (!isPlainObject(model) || model.reasoning !== true) return [];
  const map = model.thinkingLevelMap;
  if (!isPlainObject(map)) return [];
  return EFFORT_LEVELS.filter((level) => Object.prototype.hasOwnProperty.call(map, level) && map[level] !== null && map[level] !== undefined);
}

// The version a routing id names, e.g. `gpt-6.2-sol` -> [6, 2]. An id without one never wins a
// "newest" comparison.
function versionOf(id) {
  const match = /^gpt-([0-9]+(?:\.[0-9]+)*)(?:-|$)/.exec(id);
  if (!match) return null;
  return match[1].split('.').map((part) => Number(part));
}

function compareVersions(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = index < left.length ? left[index] : 0;
    const b = index < right.length ? right[index] : 0;
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
}

// S13's fallback order for the newest listed id: the highest version, first listed on a tie.
function newestModelId(ids) {
  let best = '';
  let bestVersion = null;
  for (const id of ids) {
    const version = versionOf(id);
    if (version === null) continue;
    if (bestVersion === null || compareVersions(version, bestVersion) > 0) {
      best = id;
      bestVersion = version;
    }
  }
  return best;
}

// S13: the astra default when it is listed, else the newest listed, else the session's own
// `openai-codex` model. Nothing else is ever the default.
function defaultCodexModel(models, sessionModelId = '') {
  const ids = models.map((model) => model.id);
  if (ids.includes(CODEX_ASTRA_MODEL)) return CODEX_ASTRA_MODEL;
  const newest = newestModelId(ids);
  if (newest !== '') return newest;
  if (sessionModelId !== '' && ids.includes(sessionModelId)) return sessionModelId;
  return ids.length > 0 ? ids[0] : '';
}

// The session's own model, and only when it IS a codex model: anything else is not a routing id.
function sessionCodexModelId(ctx) {
  const model = ctx && ctx.model;
  if (!isPlainObject(model)) return '';
  if (providers.providerOf(model) !== CODEX_PROVIDER) return '';
  return typeof model.id === 'string' ? model.id : '';
}

// The codex entries: Pi's ids with the effort each reports. When Pi lists none, the session's
// own model is the single entry, which is what makes S13's third fallback reachable.
function codexModels({ registry, sessionModelId }) {
  const seen = new Set();
  const models = [];
  for (const model of listedModels(registry, CODEX_PROVIDER)) {
    const id = isPlainObject(model) && typeof model.id === 'string' ? model.id : '';
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, effort: effortValuesOf(model) });
  }
  if (models.length === 0 && sessionModelId !== '') models.push({ id: sessionModelId, effort: [] });
  return models;
}

function codexEntry({ registry, ctx }) {
  const sessionModelId = sessionCodexModelId(ctx);
  const models = codexModels({ registry, sessionModelId });
  const status = providers.subscriptionStatus(registry);
  return {
    kind: 'provider',
    id: CODEX_SELECTION,
    label: CODEX_LABEL,
    status,
    statusLabel: providers.STATUS_LABELS[status],
    defaultModel: defaultCodexModel(models, sessionModelId),
    models,
  };
}

// The whole external section, in its fixed order: codex first, then the roster as `providers`
// builds it. Image models report no effort values, so their only effort entry is the default.
function externalEntries({ registry, ctx }) {
  const roster = providers.buildRoster({ registry }).map((entry) => ({
    kind: 'provider',
    id: entry.id,
    label: entry.label,
    status: entry.status,
    statusLabel: entry.statusLabel,
    defaultModel: entry.defaultModel,
    models: (Array.isArray(entry.models) ? entry.models : []).map((model) => ({ id: model.id, effort: [] })),
  }));
  return [codexEntry({ registry, ctx }), ...roster];
}

// S10/T26: the one spelling a notification uses. Every pick is reported PROVIDER-QUALIFIED
// (`codex:<routing id>`, `openai:<model>`, `google:<model>`, `openrouter:<model>`), so a person reads
// the same spelling the tool and the schema name, while the document holds the bare model under that
// provider's own key.
function modelKeyLabel(entry, modelId) {
  return `${entry.id}:${modelId}`;
}

// The model stored FOR THIS PROVIDER, through `settings.modelForProvider`, which also reads the
// legacy provider-qualified `model` as this provider's own when it names it. Nothing is attributed
// by guessing: a bare id in an older document is not shown as any provider's current model.
function storedModelFor(entry, block) {
  return settings.modelForProvider(block, entry.id);
}

// S7: the document that supplies one provider's model, read from each document's own block — so a
// model chosen for the project stays the project's even when it names the same id the global
// selection names. "" means nothing is stored for that model, so it is the provider's own default and
// belongs to no document.
function modelScopeOf(documents, entry) {
  if (settings.modelForProvider(documents.project, entry.id) !== '') return PROJECT_SCOPE;
  if (settings.modelForProvider(documents.global, entry.id) !== '') return GLOBAL_SCOPE;
  return '';
}

// S4: the thinking level in effect for one provider's model — the level stored with it, and only
// when THAT model reports it in Pi's own metadata. A model that reports no level is shown none, and
// a level is never borrowed from another model of the same provider.
function effortInEffect(entry, block) {
  const level = settings.effortForProvider(block, entry.id);
  if (level === '') return '';
  const model = storedModelFor(entry, block) || entry.defaultModel;
  const listed = entry.models.find((candidate) => candidate.id === model);
  return listed !== undefined && listed.effort.includes(level) ? level : '';
}

// One provider row: what it is, whether it can generate, and the model that is in effect for it
// — the stored one when this provider has one, else this provider's own default — with the thinking
// level chosen with that model (S4).
function providerRowLine(entry, block) {
  const current = storedModelFor(entry, block);
  const level = effortInEffect(entry, block);
  const thinking = level === '' ? '' : ` · ${level}`;
  let modelText = 'no model';
  if (current !== '') modelText = `current: ${current}${thinking}`;
  else if (entry.defaultModel !== '') modelText = `default: ${entry.defaultModel}${thinking}`;
  return `${entry.label} · ${entry.statusLabel} · ${modelText}`;
}

// S4: a model list entry carries the thinking level too, and only the entry it was chosen for does.
function modelOptionLine(model, currentModel, defaultModel, effort) {
  const inEffect = isNonblank(currentModel) ? currentModel : defaultModel;
  const thinking = effort !== '' && model.id === inEffect ? ` · ${effort}` : '';
  if (isNonblank(currentModel) && model.id === currentModel) return `${model.id} · current${thinking}`;
  if (model.id === defaultModel) return `${model.id} · default${thinking}`;
  return model.id;
}

// --- the local section ------------------------------------------------------------------

// S9: the local list keeps every entry of one focus in ONE run — the dominant focus (the one with
// most entries) first, every other focus after it as its own run, and the catalog's own order inside
// each run — so `general` reads together and the pixel art preset follows it instead of splitting the
// list. Ties keep the order the focuses first appear in the catalog.
function orderByFocus(entries) {
  const runs = new Map();
  for (const entry of entries) {
    const focus = catalog.focusLabelOf(entry);
    if (!runs.has(focus)) runs.set(focus, []);
    runs.get(focus).push(entry);
  }
  return [...runs.values()]
    .map((items, index) => ({ items, index }))
    .sort((left, right) => (right.items.length - left.items.length) || (left.index - right.index))
    .flatMap((run) => run.items);
}

// Every local row, with the size that is true for it: the catalog's published download size
// before an install — the components still missing, and the base a preset needs when it is not there
// yet (T29) — and the bytes actually on disk after one. `present` is the set of catalog file names
// already under the root, read once per frame.
function localRows({ root, entries }) {
  let installed = [];
  let present = new Set();
  let unreadable = false;
  try {
    installed = store.listInstalled(root, entries);
    present = store.presentFiles(root);
  } catch {
    unreadable = true;
  }
  const byId = new Map();
  for (const item of installed) byId.set(item.id, item);
  const rows = orderByFocus(entries).map((entry) => ({
    kind: 'local',
    id: entry.id,
    label: entry.label,
    entry,
    focus: catalog.focusLabelOf(entry),
    installed: byId.get(entry.id) ?? null,
    pending: catalog.pendingOf(entry, entries, present),
  }));
  return { rows, unreadable };
}

// T29 (S33a): the focus comes BEFORE the label, so a person scanning the list reads what each model
// is for first: `local · pixel art · Pixel Art XL (SDXL + LoRA) · not installed · 170.5 MB + base
// 6.94 GB`. One primary fact per column, and the size column states what an install would download
// now — the adapter alone when its base is already there, both when it is not.
function localRowLine(row) {
  const focus = typeof row.focus === 'string' && row.focus !== '' ? row.focus : catalog.focusLabelOf(row.entry);
  const state = row.installed === null ? 'not installed' : 'installed';
  return `local · ${focus} · ${row.label} · ${state} · ${localSizeText(row)}`;
}

function localSizeText(row) {
  if (row.installed !== null) return `${catalog.formatBytes(row.installed.bytes)} on disk`;
  const parts = [];
  if (row.pending.ownBytes > 0) parts.push(catalog.formatBytes(row.pending.ownBytes));
  for (const required of row.pending.requires) {
    if (!required.installed) parts.push(`base ${catalog.formatBytes(required.bytes)}`);
  }
  return parts.join(' + ');
}

// S9's confirmation, as the list of facts it owes BEFORE anything is downloaded. The catalog owns
// the figures, the components and the licence; this function only states them, and says plainly when
// the licence is NON-COMMERCIAL or when the memory figure is an estimate rather than a measurement.
// T29 (S33b): a multi-file entry states the total still to download, one line per file it will fetch,
// and, for a preset, whether its base is already installed or is downloaded with it. T35 (S35): when
// the native runtime binding does not resolve, ONE extra line says the install brings it along; when
// it resolves the line is absent, because there is nothing to install.
function confirmationLines(row, options) {
  const facts = isPlainObject(options) ? options : {};
  const data = catalog.confirmationData(row.entry, { pending: row.pending });
  const licence = data.license;
  const lines = [`Download: ${data.downloadSize}`];
  for (const required of data.requires) {
    lines.push(required.installed
      ? `Base: ${required.label} · already installed`
      : `Base: ${required.label} · ${required.size} downloaded with it`);
  }
  for (const file of data.pendingFiles) {
    lines.push(`File: ${file.file} (${file.size})`);
  }
  lines.push(
    data.ramBasis !== 'estimate'
      ? `Memory: ${data.minRamSize} of RAM`
      : `Memory: ${data.minRamSize} of RAM (estimated, not a measured minimum)`,
    `Format: ${data.format}`,
    `Family: ${data.family}`,
    `Focus: ${data.focusLabel}`,
    `Licence: ${licence}`,
  );
  if (/NON-COMMERCIAL/.test(licence)) lines.push('Commercial use: not allowed; this licence is NON-COMMERCIAL.');
  if (facts.runtimeMissing === true) lines.push(MESSAGES.runtime_missing);
  return lines.join('\n');
}

// What removal deletes, as facts: every file THIS entry owns (a preset's base files belong to the base
// entry and stay), their total, and one sentence saying so.
function removalLines(item) {
  const files = Array.isArray(item.components) && item.components.length > 0
    ? item.components
    : [{ file: path.basename(item.path) }];
  const lines = files.map((file) => `File: ${file.file}`);
  lines.push(
    `Size: ${catalog.formatBytes(item.bytes)}`,
    files.length === 1
      ? 'Removing it deletes this file from the local model directory.'
      : 'Removing it deletes these files from the local model directory, and never the base model they were installed with.',
  );
  return lines.join('\n');
}

// What a download can honestly say: the percentage the transport computed from a declared total,
// else one computed from the same numbers, else — when no total is known — the bytes on disk. A
// source that declares no length never gets a percentage made up for it.
function percentOf(progress) {
  const received = isPlainObject(progress) && typeof progress.receivedBytes === 'number' ? progress.receivedBytes : 0;
  const total = isPlainObject(progress) && typeof progress.totalBytes === 'number' ? progress.totalBytes : 0;
  if (isPlainObject(progress) && typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
    return `${Math.min(100, Math.max(0, Math.floor(progress.percent)))}%`;
  }
  if (total > 0) return `${Math.min(100, Math.max(0, Math.floor((received * 100) / total)))}%`;
  return `${catalog.formatBytes(received)} downloaded`;
}

// The store owns every install refusal and states it as one fixed sentence. Its one code with no
// sentence of its own (a transport that failed) falls back to ours, so nothing is ever blank.
function storeFailure(error, fallback) {
  if (error instanceof store.LocalStoreError && isNonblank(error.message)) return error.message;
  return fallback;
}

// The download, with progress and ONE cancel path: Escape, consumed while the download runs and
// released on every way out. A cancel leaves the store's own `.partial` file and installs nothing.
// T36 (S36): the progress the store reports goes to the mounted panel through `onProgress` — the
// command only adds the footer status line — and `onController` hands the mounted view the one way to
// abort it, so Escape in the panel and Escape at the terminal are the same cancel.
async function installLocal({ ui, row, root, entries, transport, onProgress, onController }) {
  if (typeof transport !== 'function') {
    notify(ui, MESSAGES.no_transport, 'error');
    return false;
  }
  const controller = new AbortController();
  if (typeof onController === 'function') {
    try {
      onController(() => controller.abort());
    } catch {
      // A view that cannot take the cancel keeps the terminal one below.
    }
  }
  let release = null;
  if (typeof ui.onTerminalInput === 'function') {
    try {
      release = ui.onTerminalInput((data) => {
        if (data !== ESCAPE) return undefined;
        controller.abort();
        return { consume: true };
      });
    } catch {
      release = null;
    }
  }
  // Before the first byte arrives the only total there is is the catalog's stated size for what this
  // install will fetch: the missing components, its requirements' included (T29).
  setStatus(ui, `image-generation: downloading ${row.label} ${percentOf({ receivedBytes: 0, totalBytes: row.pending.bytes })}`);
  try {
    await store.installModel({
      root,
      id: row.id,
      catalog: entries,
      signal: controller.signal,
      transport,
      onProgress: (progress) => {
        setStatus(ui, `image-generation: downloading ${row.label} ${percentOf(progress)}`);
        if (typeof onProgress !== 'function') return;
        try {
          onProgress(progress);
        } catch {
          // A panel that cannot draw a tick never decides the download.
        }
      },
    });
  } catch (error) {
    notify(ui, controller.signal.aborted ? MESSAGES.download_cancelled : storeFailure(error, MESSAGES.install_failed),
      controller.signal.aborted ? undefined : 'error');
    return false;
  } finally {
    if (typeof release === 'function') {
      try {
        release();
      } catch {
        // A listener that cannot be released is the host's business.
      }
    }
    if (typeof onController === 'function') {
      try {
        onController(null);
      } catch {
        // Same: a stale cancel handle is never a failed install.
      }
    }
    setStatus(ui, undefined);
  }
  notify(ui, `${row.label} is installed.`);
  return true;
}

async function chooseLocal({ ui, row, root, entries, transport, runtimeMissing, ensureRuntime, runtimeFailure, onProgress, onController, confirmed }) {
  if (row.installed !== null) {
    const answer = await ui.confirm(`Remove ${row.label}?`, removalLines(row.installed));
    if (answer !== true) return false;
    try {
      store.removeModel({ root, id: row.id, catalog: entries });
    } catch (error) {
      notify(ui, storeFailure(error, MESSAGES.remove_failed), 'error');
      return false;
    }
    notify(ui, `${row.label} was removed.`);
    return true;
  }
  const missing = runtimeMissing === true;
  // S1: when the mounted panel's own confirmation page already answered the question, no host dialog
  // is drawn — certainly not one behind the panel the person is reading.
  if (confirmed !== true) {
    const answer = await ui.confirm(`Install ${row.label}?`, confirmationLines(row, { runtimeMissing: missing }));
    if (answer !== true) return false;
  }
  // T35 (S35): the runtime comes BEFORE the weights. A binding that does not resolve is installed
  // once, and only then does the model download start; a runtime that cannot be installed downloads
  // NOTHING and leaves the entry not installed, with the one sentence that names the remedy.
  if (missing) {
    const answer = await ensureRuntime();
    if (!isPlainObject(answer) || answer.ok !== true) {
      notify(ui, isPlainObject(answer) && isNonblank(answer.message) ? answer.message : runtimeFailure, 'error');
      return false;
    }
  }
  return installLocal({ ui, row, root, entries, transport, onProgress, onController });
}

// --- the external choice ----------------------------------------------------------------

// S18: the model of ONE external provider, chosen whether or not that provider is connected — the
// model pick never changes the selected provider and never touches another provider's keys. Only a
// provider that lists no models at all is refused, because there is nothing to choose.
async function chooseProviderModel({ ui, entry, stored, settingsTarget, scope }) {
  if (entry.models.length === 0) {
    notify(ui, `${entry.label} ${MESSAGES.no_models}`, 'error');
    return false;
  }
  const currentModel = storedModelFor(entry, stored);
  const storedEffort = effortInEffect(entry, stored);
  const options = entry.models.map((model) => modelOptionLine(model, currentModel, entry.defaultModel, storedEffort));
  const answer = await ui.select(`${entry.label} model`, [...options, CANCEL]);
  if (!isNonblank(answer) || answer === CANCEL) return false;
  const chosen = entry.models.find((model) => modelOptionLine(model, currentModel, entry.defaultModel, storedEffort) === answer);
  if (chosen === undefined) return false;

  // The effort step is offered for every model, with only the default when the model reports no
  // values of its own.
  const efforts = chosen.effort.length > 0 ? chosen.effort : [EFFORT_DEFAULT];
  const effortAnswer = await ui.select(`${entry.label} · ${chosen.id} effort`, [...efforts, CANCEL]);
  if (!isNonblank(effortAnswer) || effortAnswer === CANCEL) return false;
  if (!efforts.includes(effortAnswer)) return false;
  // A level is stored; the default entry writes nothing, so the block never holds a value the
  // provider does not accept.
  const effort = effortAnswer === EFFORT_DEFAULT ? '' : effortAnswer;

  // Both choices are made, so only now is anything written — one key at a time, through the
  // byte-preserving splice that owns Pi's document, under THIS provider's own model key, so no other
  // provider's model and no selected provider is touched.
  // S2/S7: the model and its thinking go to the SAME document the provider selection lives in — the
  // project document while the header says `provider: codex · project` — so a model chosen for the
  // project stays the project's, even when it names the same model the global selection names.
  const document = scope === PROJECT_SCOPE ? PROJECT_DOCUMENT : (settingsTarget.document || SETTINGS_DOCUMENT);
  const target = { ...settingsTarget, document };
  const qualified = modelKeyLabel(entry, chosen.id);
  try {
    settings.writeImageSetting({ ...target, key: modelKey(entry), value: chosen.id });
    if (effort !== '') settings.writeImageSetting({ ...target, key: effortKey(entry), value: effort });
  } catch {
    notify(ui, document === PROJECT_DOCUMENT ? MESSAGES.project_refused : MESSAGES.write_failed, 'error');
    return false;
  }
  notify(ui, effort === ''
    ? `Image model: ${qualified} · saved in Pi's ${document} image settings.`
    : `Image model: ${qualified} · effort ${effort} · saved in Pi's ${document} image settings.`);
  return true;
}

// S18/S31a: `d` writes the GLOBAL default and `s` the PROJECT provider. The entry becomes the
// selected provider only when `selection.canSelect` says it is ready (external) or installed with
// this build's runtime binding (local). Otherwise the one fixed refusal sentence is posted as a
// single chat line through `notify` — the same channel every other notice of this command uses —
// and NOTHING is written. A project write that Pi will not take (untrusted, or a document that
// cannot be written) answers ONE fixed sentence of its own and writes nothing either.
function selectProvider({ ui, id, scope, settingsTarget, canSelect }) {
  let verdict;
  try {
    verdict = canSelect(id);
  } catch {
    verdict = { ok: false, message: '' };
  }
  if (verdict === null || typeof verdict !== 'object' || verdict.ok !== true) {
    const message = verdict !== null && typeof verdict === 'object' && isNonblank(verdict.message)
      ? verdict.message
      : MESSAGES.not_ready;
    notify(ui, message, 'error');
    return false;
  }
  const document = scope === PROJECT_SCOPE ? PROJECT_DOCUMENT : (settingsTarget.document || SETTINGS_DOCUMENT);
  try {
    settings.writeImageSetting({ ...settingsTarget, document, key: SELECTED_PROVIDER_KEY, value: id });
  } catch {
    notify(ui, document === PROJECT_DOCUMENT ? MESSAGES.project_refused : MESSAGES.write_failed, 'error');
    return false;
  }
  notify(ui, `Image provider: ${id} · saved in Pi's ${document} image settings.`);
  return true;
}

// S31b: the Pi provider id whose `/login` entry connects one image provider. `codex` is the
// subscription, whose image login this package registers (`codex-images`); every roster entry
// already carries its own credential provider, so nothing is spelled twice.
function loginIdFor(id) {
  if (id === providers.SUBSCRIPTION_SELECTION_ID) return providers.SUBSCRIPTION_IMAGE_LOGIN_ID;
  const definition = providers.DEFINITIONS.find((entry) => entry.id === id);
  return definition === undefined ? '' : definition.credential.provider;
}

// S31b: Pi 1.8 handles `/login` in the terminal before any extension sees it and exposes no function
// that starts a login, so the hand-off is the best a package can honestly do: prefill the editor with
// `/login <id>` (when the host offers that) and post ONE notice naming the command to type. No
// credential is read, written or stored here, and no Pi private module is called.
function handOffToLogin({ ui, id, label }) {
  const loginId = loginIdFor(id);
  if (loginId === '') {
    notify(ui, MESSAGES.not_ready, 'error');
    return false;
  }
  const command = `${LOGIN_COMMAND}${loginId}`;
  if (ui && typeof ui.setEditorText === 'function') {
    try {
      ui.setEditorText(command);
    } catch {
      // A host that cannot prefill still gets the sentence that names the command.
    }
  }
  notify(ui, `${label} is not connected: press Enter to run ${command}.`);
  return true;
}

// --- the ground the picker reads ---------------------------------------------------------

// Whether this build can generate locally at all, read the way the tool reads it: the native
// runtime binding must resolve — beside this package, or in the copy `runtime-install.js` puts under
// Pi's agent directory (T35). An injected `binding` is used as given by a suite.
function probeLocalBinding(env) {
  try {
    return runtimeInstall.resolveBinding({ env });
  } catch {
    return null;
  }
}

function bindingPresent(binding) {
  let runtime = null;
  try {
    runtime = require('./local/runtime.js');
  } catch {
    return false;
  }
  if (runtime === null || typeof runtime.isBinding !== 'function') return false;
  return runtime.isBinding(binding) === true;
}

// T35: the runtime install as this command runs it. An injected seam is used as given; otherwise the
// shipped one installs `stable-diffusion-cpp-node-api@0.15.0` into `<agent dir>/npm` with a fixed
// argv and no shell. Either way the answer is normalised here, so a seam that throws or answers
// nothing still posts the ONE fixed sentence naming the manual command.
function runtimeSeam(env, injected) {
  const failure = runtimeInstall.failureMessage(runtimeInstall.installPrefix(env));
  const run = typeof injected === 'function'
    ? injected
    : () => runtimeInstall.ensureRuntime({ env });
  return async () => {
    let answer = null;
    try {
      answer = await run();
    } catch {
      answer = null;
    }
    if (isPlainObject(answer) && answer.ok === true) return { ok: true };
    return { ok: false, message: isPlainObject(answer) && isNonblank(answer.message) ? answer.message : failure };
  };
}

// Everything one frame needs, read fresh on every mount: the stored block, the external roster with
// its line, the local rows with theirs, and the SELECTED provider resolved with the same call the
// tool makes (`selection.resolveSelection`), so the header can never disagree with a call — including
// which document supplies it, which is what each header line's scope suffix names (T31 for the
// provider, S7 for the model). Nothing is persisted here: the picker only reads.
function pickerGround({ pi, ctx, env, fsOptions, registry, root, entries, binding }) {
  let stored = {};
  try {
    stored = settings.readImageSettings({ pi, ctx, env, ...fsOptions });
  } catch {
    stored = {};
  }
  // Each document on its own, so the header can say which one supplied the provider AND the model
  // (S7): two stored values can be the same id and still belong to different scopes.
  const documents = settings.documentSources({ ctx, env, ...fsOptions });
  let sources = {
    project: settings.selectedProvider(documents.project),
    global: settings.selectedProvider(documents.global),
  };
  // A host that resolved the block itself (`pi.getSettings()`) and whose documents hold nothing still
  // has one stored selection, and it is the global scope's.
  if (sources.project === '' && sources.global === '') {
    sources = { project: '', global: settings.selectedProvider(stored) };
  }
  const externals = externalEntries({ registry, ctx });
  const locals = localRows({ root, entries });
  const selectionLocals = {
    binding: bindingPresent(binding),
    installed: locals.rows
      .filter((row) => row.installed !== null)
      .map((row) => ({ id: row.id, label: row.label })),
  };
  const resolved = selection.resolveSelection({
    storedProject: sources.project,
    storedGlobal: sources.global,
    externals: selection.externalReadiness(registry),
    locals: selectionLocals,
  });
  const externalRows = externals.map((entry) => ({
    id: entry.id,
    label: entry.label,
    ready: entry.status === providers.STATUS.READY,
    line: providerRowLine(entry, stored),
    model: storedModelFor(entry, stored) || entry.defaultModel || '',
    // S4: the thinking level in effect, and S7: the document that supplies that model, if any.
    effort: effortInEffect(entry, stored),
    modelScope: modelScopeOf(documents, entry),
    entry,
  }));
  // T35 (S35): whether a local install has to bring the native runtime along, read from the same
  // answer `selection` uses, so the confirmation line and `d`'s refusal can never disagree.
  const runtimeMissing = selectionLocals.binding !== true;
  const localRowsForView = locals.rows.map((row) => ({
    id: row.id,
    label: row.label,
    installed: row.installed !== null,
    line: localRowLine(row),
    row,
    // S1: the facts this row's install question owes, drawn as a page of the panel itself — the same
    // lines the host dialog used to show, so nothing a person accepts becomes less specific.
    confirmation: row.installed === null ? confirmationLines(row, { runtimeMissing }).split('\n') : [],
  }));
  return {
    stored,
    sources,
    externals,
    locals,
    resolve: resolved,
    runtimeMissing,
    view: {
      externals: externalRows,
      locals: localRowsForView,
      localsUnreadable: locals.unreadable,
      selectedProvider: resolved.provider,
      selectedScope: resolved.scope,
    },
    canSelect: (id) => selection.canSelect(id, { registry, locals: selectionLocals }),
  };
}

// The host helpers the view measures and matches keys with, resolved lazily so a plain-node suite
// can pass its own and a build without pi-tui still renders plain text.
function tuiHelpers(injected) {
  if (injected !== null && typeof injected === 'object') return injected;
  try {
    const tui = require('@earendil-works/pi-tui');
    return tui !== null && typeof tui === 'object' ? tui : null;
  } catch {
    return null;
  }
}

// The rows a bottom-anchored overlay may draw, clamped the way the `/warp` panel clamps its own.
function overlayRows(hostTui) {
  let rows = OVERLAY_MAX_ROWS;
  try {
    const value = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
    if (Number.isFinite(value) && value > 0) rows = value;
  } catch {
    // A hostile host object never breaks the frame.
  }
  return Math.min(rows, OVERLAY_MAX_ROWS);
}

// --- the command ------------------------------------------------------------------------

// The local models directory: Pi's own agent directory, the one `settings` resolves, plus one
// name. An injected `modelsRoot` replaces it, which is how a suite stays out of the person's disk.
function localRoot(env) {
  return path.join(path.dirname(settings.documentPath({ document: 'global', env })), 'image-models');
}

// T27 (S17-S19): the `/warp`-style panel. One loop: mount the pure view, act on the effect it
// resolves with, then mount it again on the screen the person was in, so a `d` or an install leaves
// the header and the list showing the truth. A refusal never leaves the view — it is a chat notice.
// T36 (S36): a local row's install runs through the view's own `install` seam, so the panel the person
// is looking at draws the download block while it happens; when it ends the view settles with
// `refresh` and this loop mounts it again with the ground read fresh and the row telling the truth.
async function runPickerPanel({ ui, ground, settingsTarget, root, entries, transport, helpers, ensureRuntime, runtimeFailure }) {
  let changed = false;
  let localUnreadableNotified = false;
  let screen = 'entry';
  for (;;) {
    const g = pickerGround(ground());
    if (g.locals.unreadable && !localUnreadableNotified) {
      notify(ui, MESSAGES.local_unreadable, 'error');
      localUnreadableNotified = true;
    }
    // The one way the mounted panel aborts the download it started; set while one runs.
    let cancelLocal = null;
    let effect;
    try {
      effect = await ui.custom((hostTui, theme, _keybindings, done) => picker.createImagePickerView({
        ...g.view,
        screen,
        canSelect: g.canSelect,
        onRefuse: (text) => notify(ui, text, 'error'),
        helpers,
        theme,
        hostTui,
        rowsAvailable: () => overlayRows(hostTui),
        requestRender: () => {
          try {
            if (hostTui && typeof hostTui.requestRender === 'function') hostTui.requestRender();
          } catch {
            // A repaint failure never breaks navigation.
          }
        },
        install: async (rowId, onProgress, options) => {
          const row = g.view.locals.find((entry) => entry.id === rowId);
          if (row === undefined) return;
          // S1: the panel's own confirmation page already answered the install question, so the host
          // dialog is not drawn a second time — and never behind the panel.
          if (await chooseLocal({
            ui,
            row: row.row,
            root,
            entries,
            transport,
            runtimeMissing: g.runtimeMissing,
            ensureRuntime,
            runtimeFailure,
            onProgress,
            onController: (abort) => {
              cancelLocal = abort;
            },
            confirmed: isPlainObject(options) && options.confirmed === true,
          })) changed = true;
        },
        cancelInstall: () => {
          const abort = cancelLocal;
          if (typeof abort === 'function') abort();
        },
        done,
      }), PICKER_OVERLAY);
    } catch {
      // T25: a host that cannot draw the panel is one fixed sentence, never a stack. The registered
      // handler turns this into `picker_failed`; the run itself stays a report.
      throw new Error('picker_failed');
    }
    if (effect !== null && typeof effect === 'object' && typeof effect.kind === 'string') {
      if (effect.kind === 'close') return { cancelled: true, changed };
      // S31b: the panel is already closed by the effect that resolved it, so the hand-off is the
      // last thing this run does; nothing is written and no second frame is mounted.
      if (effect.kind === 'login') {
        handOffToLogin({ ui, id: effect.id, label: effect.label });
        return { cancelled: true, changed };
      }
      if (effect.kind === 'model') screen = 'external';
      // T36 (S36): a local row's install ran in place, so the panel comes back on the screen the
      // person was in, with the ground read fresh and the row's new state.
      else if (effect.kind === 'refresh' && effect.screen === 'local') screen = 'local';
      if (effect.kind === 'model') {
        const row = g.view.externals.find((entry) => entry.id === effect.id);
        // S2/S7: the model and its thinking are written to the document the provider selection lives in.
        if (row !== undefined && await chooseProviderModel({
          ui,
          entry: row.entry,
          stored: g.stored,
          settingsTarget,
          scope: g.resolve.scope,
        })) changed = true;
      } else if (effect.kind === 'default') {
        if (selectProvider({ ui, id: effect.id, scope: effect.scope, settingsTarget, canSelect: g.canSelect })) changed = true;
      }
      continue;
    }
    // A host that resolved without an effect closed the panel.
    return { cancelled: true, changed };
  }
}

// T27: the same two levels through `ctx.ui.select` for a host with no `ctx.ui.custom`. Each provider
// gets its explicit `Use as image provider: <label>` row, so `d`'s capability is not lost; `Back`
// returns to the two entries and `Cancel` ends the command.
async function runSelectPicker({ ui, ground, settingsTarget, root, entries, transport, ensureRuntime, runtimeFailure }) {
  let changed = false;
  let localUnreadableNotified = false;
  let screen = 'entry';
  for (;;) {
    const g = pickerGround(ground());
    if (g.locals.unreadable && !localUnreadableNotified) {
      notify(ui, MESSAGES.local_unreadable, 'error');
      localUnreadableNotified = true;
    }
    if (screen === 'entry') {
      const answer = await ui.select(PICKER_TITLE, [EXTERNAL_HEADER, LOCAL_HEADER, CANCEL]);
      if (!isNonblank(answer) || answer === CANCEL) return { cancelled: true, changed };
      if (answer === EXTERNAL_HEADER) screen = 'external';
      else if (answer === LOCAL_HEADER) screen = 'local';
      else return { cancelled: true, changed };
      continue;
    }
    const rows = screen === 'external' ? g.view.externals : g.view.locals;
    const options = [
      ...rows.map((row) => row.line),
      ...rows.map((row) => `${USE_AS}${row.label}`),
      BACK,
      CANCEL,
    ];
    const answer = await ui.select(screen === 'external' ? EXTERNAL_HEADER : LOCAL_HEADER, options);
    if (!isNonblank(answer) || answer === CANCEL) return { cancelled: true, changed };
    if (answer === BACK) {
      screen = 'entry';
      continue;
    }
    const row = rows.find((candidate) => candidate.line === answer);
    if (row !== undefined) {
      if (screen === 'external') {
        const entry = g.externals.find((candidate) => candidate.id === row.id);
        // S31b: the same hand-off the panel does — a provider that is not connected sends the
        // person to Pi's own `/login` instead of a model list.
        if (row.ready !== true) {
          handOffToLogin({ ui, id: row.id, label: row.label });
          return { cancelled: true, changed };
        }
        if (entry !== undefined && await chooseProviderModel({
          ui,
          entry,
          stored: g.stored,
          settingsTarget,
          scope: g.resolve.scope,
        })) changed = true;
      } else if (await chooseLocal({
        ui,
        row: row.row,
        root,
        entries,
        transport,
        runtimeMissing: g.runtimeMissing,
        ensureRuntime,
        runtimeFailure,
      })) {
        changed = true;
      }
      continue;
    }
    if (answer.startsWith(USE_AS)) {
      const label = answer.slice(USE_AS.length);
      const chosen = rows.find((candidate) => candidate.label === label);
      if (chosen === undefined) return { cancelled: true, changed };
      const id = screen === 'local' ? `${settings.LOCAL_SELECTION_PREFIX}${chosen.id}` : chosen.id;
      // The fallback keeps `d`'s capability: its explicit row is the GLOBAL default.
      if (selectProvider({ ui, id, scope: GLOBAL_SCOPE, settingsTarget, canSelect: g.canSelect })) changed = true;
      continue;
    }
    // An answer this picker never offered changes nothing.
    return { cancelled: true, changed };
  }
}

async function runImageModelCommand(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const ctx = isPlainObject(opts.ctx) ? opts.ctx : {};
  const ui = opts.ui === undefined ? ctx.ui : opts.ui;
  const registry = opts.registry === undefined ? ctx.modelRegistry : opts.registry;
  const env = opts.env === undefined ? process.env : opts.env;
  const entries = Array.isArray(opts.catalog) ? opts.catalog : catalog.LOCAL_MODELS;
  // The download the store runs: an injected one when a suite supplies it, else the shipped HTTPS
  // transport built over the injected HTTP layer (the registered command hands over the platform
  // fetch). With neither, nothing can be downloaded and the install says so.
  const transport = typeof opts.transport === 'function'
    ? opts.transport
    : (typeof opts.fetchImpl === 'function'
      ? download.createDownloadTransport({ fetchImpl: opts.fetchImpl, catalog: entries })
      : undefined);
  const documentName = settings.DOCUMENT_NAMES.includes(opts.document) ? opts.document : SETTINGS_DOCUMENT;
  const root = isNonblank(opts.modelsRoot) ? opts.modelsRoot : localRoot(env);
  const fsOptions = opts.fs === undefined ? {} : { fs: opts.fs };
  const settingsTarget = { document: documentName, ctx, env, ...fsOptions };
  // The runtime binding: injected as given (including `null`), else probed once per command. It
  // decides whether an INSTALLED local model is selectable, exactly as the tool's resolver does, and
  // whether an install has to bring the runtime along (T35).
  const binding = Object.prototype.hasOwnProperty.call(opts, 'binding') ? opts.binding : probeLocalBinding(env);
  // T35 (S35): the ONE seam that can install the native runtime, normalised so every answer is
  // `{ ok: true }` or `{ ok: false, message }` with the filled-in sentence. A suite injects its own,
  // so no test ever runs npm.
  const ensureRuntime = runtimeSeam(env, opts.ensureRuntime);
  const runtimeFailure = runtimeInstall.failureMessage(runtimeInstall.installPrefix(env));
  const ground = () => ({ pi: opts.pi, ctx, env, fsOptions, registry, root, entries, binding });

  if (!ui || typeof ui.select !== 'function') return { ok: false, cancelled: false, changed: false, reason: 'no-ui' };
  const rawArgs = String(opts.args ?? '').trim();
  if (rawArgs !== '') {
    notify(ui, MESSAGES.arguments, 'error');
    return { ok: false, cancelled: false, changed: false, reason: 'arguments' };
  }

  const flow = typeof ui.custom === 'function'
    ? await runPickerPanel({
      ui,
      ground,
      settingsTarget,
      root,
      entries,
      transport,
      helpers: tuiHelpers(opts.helpers),
      ensureRuntime,
      runtimeFailure,
    })
    : await runSelectPicker({ ui, ground, settingsTarget, root, entries, transport, ensureRuntime, runtimeFailure });
  return { ok: true, cancelled: flow.cancelled === true, changed: flow.changed === true };
}

function registerImageModelCommand(pi) {
  if (typeof pi?.registerCommand !== 'function') return false;
  pi.registerCommand('image-generation', {
    description: DESCRIPTION,
    handler: async (args, ctx) => {
      try {
        await runImageModelCommand({ args, ctx, pi, fetchImpl: globalThis.fetch });
      } catch {
        // T25: the ONE silent path. A host with no `ui`, or one whose `notify` throws, offers no
        // channel to report through, and a picker it failed to draw must not take the session
        // down — so the failure falls through unthrown. Everywhere else it is exactly one fixed
        // sentence: never the host's own message, a path or a stack.
        notify(ctx?.ui, MESSAGES.picker_failed, 'error');
      }
    },
  });
  return true;
}

module.exports = {
  DESCRIPTION,
  MESSAGES,
  registerImageModelCommand,
  runImageModelCommand,
};
