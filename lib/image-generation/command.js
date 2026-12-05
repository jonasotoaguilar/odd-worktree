'use strict';
// T12 (S9, S10, S13 — image-generation): `/image-model`, one command with two sections.
//
// What the person sees, in this order:
//   1. EXTERNAL providers — `codex` (the ChatGPT subscription: no image model of its own, only
//      the ROUTING ids Pi lists for `openai-codex`), then the three providers Pi already knows
//      (`openai`, `google`, `openrouter`). Every row says its readiness (`ready`, `no key`,
//      `no login`, `unconfigured`) and the model stored for it, so a provider that cannot be
//      used is SHOWN with its reason instead of disappearing. Choosing a ready one opens its
//      model list — read from Pi (`getModels` for codex, `getModelsOfType('image')` for the
//      hosted list), never hardcoded — and then its effort values, offered only when that
//      model reports them in Pi's own metadata (`reasoning` + `thinkingLevelMap`), with the one
//      `default` entry when it does not. Both choices are written only after both were made, so
//      a cancel anywhere writes nothing — under THAT provider's own keys (`<provider>Model`,
//      `<provider>Effort`, T26), so one provider's pick never touches another's or the selection.
//   2. LOCAL models from the catalog (S9), each row marked `local` and `installed` /
//      `not installed` with its size. A not-installed row offers the install: the confirmation
//      states the download size, the estimated RAM (and that it is an estimate), the format,
//      the family and the licence — saying so explicitly when the licence is NON-COMMERCIAL —
//      and only then does the download start, through the shipped HTTPS transport
//      (`local/download.js`), with progress and one cancel path (Escape). An installed row
//      offers removal after a confirmation that names the file and its size.
//
// What it never does:
// - Write the settings document wholesale. The one write is `settings.writeImageSetting`, the
//   byte-preserving single-key splice, on Pi's own document (global: `<agent dir>/settings.json`).
//   The block, its keys and their validation stay that module's, and so does every refusal.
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
const store = require('./local/store.js');

// The two section headings and the one cancel line, in the picker's own order.
const EXTERNAL_HEADER = 'External providers';
const LOCAL_HEADER = 'Local models';
const PICKER_TITLE = 'Image model';
const CANCEL = 'Cancel';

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
const STATUS_KEY = 'image-model';
const ESCAPE = '\u001b';

const DESCRIPTION = "Choose the image model: Pi's external providers with their readiness and model, or a local model to install or remove; the choice is saved in Pi's global image settings";

const MESSAGES = Object.freeze({
  arguments: 'image-model takes no argument. Nothing was changed.',
  not_ready: 'Pi holds no usable credential for it, so this provider cannot generate images. Nothing was changed.',
  no_models: 'lists no models in Pi, so there is nothing to choose. Nothing was changed.',
  local_unreadable: 'image-model could not read the local model directory, so local models are not shown.',
  write_failed: "The choice could not be saved in Pi's image settings document.",
  no_transport: 'image-model cannot download that model: this build has no download transport. Nothing was downloaded.',
  download_cancelled: 'The download was cancelled; nothing was installed.',
  install_failed: 'The local model could not be installed; nothing was installed.',
  remove_failed: 'The local model could not be removed; nothing was removed.',
  picker_failed: 'image-model could not show its picker: the host failed to draw the dialog. Nothing was changed.',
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

// One provider row: what it is, whether it can generate, and the model that is in effect for it
// — the stored one when this provider has one, else this provider's own default.
function providerRowLine(entry, block) {
  const current = storedModelFor(entry, block);
  let modelText = 'no model';
  if (current !== '') modelText = `current: ${current}`;
  else if (entry.defaultModel !== '') modelText = `default: ${entry.defaultModel}`;
  return `${entry.label} · ${entry.statusLabel} · ${modelText}`;
}

function modelOptionLine(model, currentModel, defaultModel) {
  if (isNonblank(currentModel) && model.id === currentModel) return `${model.id} · current`;
  if (model.id === defaultModel) return `${model.id} · default`;
  return model.id;
}

// --- the local section ------------------------------------------------------------------

// Every local row, with the size that is true for it: the catalog's published download size
// before an install, and the bytes actually on disk after one.
function localRows({ root, entries }) {
  let installed = [];
  let unreadable = false;
  try {
    installed = store.listInstalled(root, entries);
  } catch {
    unreadable = true;
  }
  const byId = new Map();
  for (const item of installed) byId.set(item.id, item);
  const rows = entries.map((entry) => ({
    kind: 'local',
    id: entry.id,
    label: entry.label,
    entry,
    installed: byId.get(entry.id) ?? null,
  }));
  return { rows, unreadable };
}

function localRowLine(row) {
  const size = row.installed === null
    ? `${catalog.formatBytes(row.entry.downloadBytes)} download`
    : `${catalog.formatBytes(row.installed.bytes)} on disk`;
  return `local · ${row.label} · ${row.installed === null ? 'not installed' : 'installed'} · ${size}`;
}

// S9's confirmation, as the list of facts it owes BEFORE anything is downloaded. The catalog owns
// the figures and the licence; this function only states them, and says plainly when the licence
// is NON-COMMERCIAL or when the memory figure is an estimate rather than a measurement.
function confirmationLines(entry) {
  const data = catalog.confirmationData(entry);
  const licence = data === null ? '' : data.license;
  const lines = [
    `Download: ${data === null ? catalog.formatBytes(entry.downloadBytes) : data.downloadSize}`,
    data === null || data.ramBasis !== 'estimate'
      ? `Memory: ${data === null ? catalog.formatBytes(entry.minRamBytes) : data.minRamSize} of RAM`
      : `Memory: ${data.minRamSize} of RAM (estimated, not a measured minimum)`,
    `Format: ${data === null ? entry.format : data.format}`,
    `Family: ${data === null ? entry.family : data.family}`,
    `Licence: ${licence}`,
  ];
  if (/NON-COMMERCIAL/.test(licence)) lines.push('Commercial use: not allowed; this licence is NON-COMMERCIAL.');
  return lines.join('\n');
}

function removalLines(item) {
  return [
    `File: ${path.basename(item.path)}`,
    `Size: ${catalog.formatBytes(item.bytes)}`,
    'Removing it deletes this file from the local model directory.',
  ].join('\n');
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
async function installLocal({ ui, row, root, entries, transport }) {
  if (typeof transport !== 'function') {
    notify(ui, MESSAGES.no_transport, 'error');
    return false;
  }
  const controller = new AbortController();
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
  // Before the first byte arrives the only total there is is the catalog's stated size.
  setStatus(ui, `image-model: downloading ${row.label} ${percentOf({ receivedBytes: 0, totalBytes: row.entry.downloadBytes })}`);
  try {
    await store.installModel({
      root,
      id: row.id,
      catalog: entries,
      signal: controller.signal,
      transport: (request) => transport({
        ...request,
        onProgress: (progress) => setStatus(ui, `image-model: downloading ${row.label} ${percentOf(progress)}`),
      }),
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
    setStatus(ui, undefined);
  }
  notify(ui, `${row.label} is installed.`);
  return true;
}

async function chooseLocal({ ui, row, root, entries, transport }) {
  if (row.installed !== null) {
    const confirmed = await ui.confirm(`Remove ${row.label}?`, removalLines(row.installed));
    if (confirmed !== true) return false;
    try {
      store.removeModel({ root, id: row.id, catalog: entries });
    } catch (error) {
      notify(ui, storeFailure(error, MESSAGES.remove_failed), 'error');
      return false;
    }
    notify(ui, `${row.label} was removed.`);
    return true;
  }
  const confirmed = await ui.confirm(`Install ${row.label}?`, confirmationLines(row.entry));
  if (confirmed !== true) return false;
  return installLocal({ ui, row, root, entries, transport });
}

// --- the external choice ----------------------------------------------------------------

async function chooseProvider({ ui, entry, stored, settingsTarget }) {
  // Shown, but not selectable for generation (S8): a provider that is not ready says why and
  // nothing is written.
  if (entry.status !== providers.STATUS.READY) {
    notify(ui, `${entry.label} is ${entry.statusLabel}: ${MESSAGES.not_ready}`, 'error');
    return false;
  }
  if (entry.models.length === 0) {
    notify(ui, `${entry.label} ${MESSAGES.no_models}`, 'error');
    return false;
  }
  const currentModel = storedModelFor(entry, stored);
  const options = entry.models.map((model) => modelOptionLine(model, currentModel, entry.defaultModel));
  const answer = await ui.select(`${entry.label} model`, [...options, CANCEL]);
  if (!isNonblank(answer) || answer === CANCEL) return false;
  const chosen = entry.models.find((model) => modelOptionLine(model, currentModel, entry.defaultModel) === answer);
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
  const qualified = modelKeyLabel(entry, chosen.id);
  try {
    settings.writeImageSetting({ ...settingsTarget, key: modelKey(entry), value: chosen.id });
    if (effort !== '') settings.writeImageSetting({ ...settingsTarget, key: effortKey(entry), value: effort });
  } catch {
    notify(ui, MESSAGES.write_failed, 'error');
    return false;
  }
  notify(ui, effort === ''
    ? `Image model: ${qualified} · saved in Pi's ${SETTINGS_DOCUMENT} image settings.`
    : `Image model: ${qualified} · effort ${effort} · saved in Pi's ${SETTINGS_DOCUMENT} image settings.`);
  return true;
}

// --- the command ------------------------------------------------------------------------

// The local models directory: Pi's own agent directory, the one `settings` resolves, plus one
// name. An injected `modelsRoot` replaces it, which is how a suite stays out of the person's disk.
function localRoot(env) {
  return path.join(path.dirname(settings.documentPath({ document: 'global', env })), 'image-models');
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
  const settingsTarget = {
    document: documentName,
    ctx,
    env,
    ...(opts.fs === undefined ? {} : { fs: opts.fs }),
  };

  if (!ui || typeof ui.select !== 'function') return { ok: false, cancelled: false, changed: false, reason: 'no-ui' };
  const rawArgs = String(opts.args ?? '').trim();
  if (rawArgs !== '') {
    notify(ui, MESSAGES.arguments, 'error');
    return { ok: false, cancelled: false, changed: false, reason: 'arguments' };
  }

  let changed = false;
  let localUnreadableNotified = false;
  for (;;) {
    let stored = {};
    try {
      stored = settings.readImageSettings({ pi: opts.pi, ctx, env, ...(opts.fs === undefined ? {} : { fs: opts.fs }) });
    } catch {
      stored = {};
    }
    const externals = externalEntries({ registry, ctx });
    const locals = localRows({ root, entries });
    if (locals.unreadable && !localUnreadableNotified) {
      notify(ui, MESSAGES.local_unreadable, 'error');
      localUnreadableNotified = true;
    }
    const rows = [
      { kind: 'header', label: EXTERNAL_HEADER },
      ...externals.map((entry) => ({ ...entry, line: providerRowLine(entry, stored) })),
      { kind: 'header', label: LOCAL_HEADER },
      ...locals.rows.map((row) => ({ ...row, line: localRowLine(row) })),
    ];
    const lineOf = (row) => (row.kind === 'header' ? row.label : row.line);
    const answer = await ui.select(PICKER_TITLE, [...rows.map(lineOf), CANCEL]);
    if (!isNonblank(answer) || answer === CANCEL) return { ok: true, cancelled: true, changed };
    const row = rows.find((candidate) => lineOf(candidate) === answer);
    if (row === undefined || row.kind === 'header') continue;
    if (row.kind === 'provider') {
      if (await chooseProvider({ ui, entry: row, stored, settingsTarget })) changed = true;
    } else if (await chooseLocal({ ui, row, root, entries, transport })) {
      changed = true;
    }
  }
}

function registerImageModelCommand(pi) {
  if (typeof pi?.registerCommand !== 'function') return false;
  pi.registerCommand('image-model', {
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
