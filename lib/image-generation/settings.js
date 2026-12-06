'use strict';
// T6/T11 (S7, S8 — image-generation): the image settings block in Pi's own settings
// documents, and the one validated write `/image-generation` needs.
//
// This module owns no file of this package. The block is one namespaced key,
// `imageGeneration`, inside Pi's settings document:
// - global: `<agent dir>/settings.json`, where the agent dir is
//   `PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`;
// - project: `<cwd>/.pi/settings.json`, read and written only when Pi reports the
//   project trusted (`ctx.isProjectTrusted()`).
//
// Reading prefers the two DOCUMENTS `/image-generation` writes: a value a document holds is the one
// that wins, because Pi's own snapshot (`pi.getSettings()`) answers a cache that can still hold the
// value a pick just replaced. That snapshot is the FALLBACK — for the keys no document carries, and
// for a host whose documents cannot be read. Without either, the two documents are read directly,
// project over global, and an untrusted project document is never opened. Per-call values are merged
// last, so a tool parameter beats a stored value. No environment variable supplies a setting value.
//
// The block has a default destination plus one optional directory, not a save-mode
// matrix: `saveDir` is the only destination key, beside `transport`, `outputFormat`,
// `background` and the SELECTED PROVIDER `provider` (S15). One model and one effort are remembered
// PER PROVIDER — `<provider>Model` and `<provider>Effort` for `codex`, `openai`, `google` and
// `openrouter` — so choosing a model for one provider never changes the selected provider and never
// overwrites another provider's model. An `effort` is a real level name `/image-generation` selected for
// that provider's model (S10), or absent when the model reports none, so nothing here stores a value
// a provider does not accept.
//
// The pre-T26 pair `model` (spelled `<provider>:<model>`) and `effort` is still read and still
// validated: an existing document keeps working as that provider's model and effort, which is what
// makes the migration in `selectedProvider`, `modelForProvider` and `effortForProvider` one with no
// re-pick and no rewrite of the person's file.
//
// Writing is BYTE PRESERVING for everything it does not change. The write parses only
// enough JSON structure to locate the namespace block and the one value span, then
// splices that span. Neighbouring keys, CRLF, indentation, escapes and numeric
// spellings stay byte-identical; the document is never reserialized. A duplicate key,
// a non-object block, malformed JSON or any other ambiguous structure is refused with
// `write_failed` instead of guessed at. The final replacement is atomic: write a
// same-directory temporary file, then rename it.
//
// A project write refuses to pass through a symlink that leaves the project: the real
// path of `<cwd>/.pi` (and an existing settings file) must stay inside the resolved
// project root. Otherwise nothing is written and the error says why.
//
// The surface `/image-generation`, the selection resolver and the tool call:
//   NAMESPACE, SETTING_KEYS
//   readImageSettings({ pi, ctx, env, fs })
//   providerSources({ ctx, env, fs })   — which document holds `provider` (T31)
//   effectiveImageSettings({ pi, ctx, env, fs, overrides })
//   writeImageSetting({ document, key, value, ctx, env, fs })
//   removeImageSetting({ document, key, ctx, env, fs })
//   selectedProvider(block), modelForProvider(block, id), effortForProvider(block, id)
//   modelSource(documents, id)          — the model in effect and the document supplying it (S7)
//   effortInEffect(block, id, levels)   — the ONE validity rule for a thinking level (S4)
//   modelKeyFor(id), effortKeyFor(id), LOCAL_SELECTION_PREFIX, PROVIDER_SELECTION_IDS
//
// `fs` is a test seam; production callers omit it. The functions are synchronous and
// local: nothing here opens a socket or starts a timer.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAMESPACE = 'imageGeneration';

const SETTING_VALUES = Object.freeze({
  transport: Object.freeze(['subscription', 'images']),
  outputFormat: Object.freeze(['png', 'jpeg', 'webp']),
  background: Object.freeze(['transparent', 'opaque', 'auto']),
});

// T26 (S15, S16): the one selected provider, and the four external ids it can name. A local model is
// spelled `local:<id>`, the same spelling `/image-generation` offers and the tool dispatches.
const SELECTED_PROVIDER_KEY = 'provider';
const LOCAL_SELECTION_PREFIX = 'local:';
const PROVIDER_SELECTION_IDS = Object.freeze(['codex', 'openai', 'google', 'openrouter']);
const SETTING_PATTERNS = Object.freeze({
  provider: /^(?:codex|openai|google|openrouter|local:[A-Za-z0-9][A-Za-z0-9._-]*)$/,
});

// `model` and `effort` are the pre-T26 pair, read as the legacy selection and never written by this
// build's picker again. The per-provider keys are the shape that replaces it.
const STRING_KEYS = Object.freeze([
  'saveDir',
  'model',
  'effort',
  ...PROVIDER_SELECTION_IDS.flatMap((id) => [`${id}Model`, `${id}Effort`]),
]);
const SETTING_KEYS = Object.freeze([
  ...Object.keys(SETTING_VALUES),
  ...Object.keys(SETTING_PATTERNS),
  ...STRING_KEYS,
]);

const DOCUMENT_NAMES = Object.freeze(['global', 'project']);

const MESSAGES = Object.freeze({
  invalid_document: 'The image settings target must be `global` or `project`.',
  invalid_key: 'That key is not part of the image settings block.',
  invalid_value: 'That value is not valid for the image settings key.',
  invalid_file: 'The image settings document is not a JSON object.',
  untrusted_project: 'The project image settings document is used only when Pi trusts this project.',
  symlink_refused: 'The project image settings path resolves outside the project, so it was not written.',
  write_failed: 'The image settings document could not be written; the previous document is unchanged.',
});

class SettingsError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.invalid_value);
    this.name = 'SettingsError';
    this.code = code;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\u0000');
}

function isKnownKey(key) {
  return typeof key === 'string' && SETTING_KEYS.includes(key);
}

function isValidValue(key, value) {
  if (!isKnownKey(key)) return false;
  if (Object.prototype.hasOwnProperty.call(SETTING_VALUES, key)) {
    return typeof value === 'string' && SETTING_VALUES[key].includes(value);
  }
  if (Object.prototype.hasOwnProperty.call(SETTING_PATTERNS, key)) {
    return isNonblankString(value) && SETTING_PATTERNS[key].test(value);
  }
  return isNonblankString(value);
}

// The key one external provider's remembered model (and effort) lives under.
function modelKeyFor(providerId) {
  return `${providerId}Model`;
}

function effortKeyFor(providerId) {
  return `${providerId}Effort`;
}

// The pre-T26 selection, read as it was written: one `model` spelled `<provider>:<model>`. It is
// never guessed at — an unattributable spelling selects nothing — and it is never rewritten, so a
// document from before T26 keeps working exactly as its owner left it.
function legacySelection(block) {
  if (!isPlainObject(block) || !isNonblankString(block.model)) return { provider: '', model: '' };
  const stored = block.model.trim();
  const cut = stored.indexOf(':');
  if (cut <= 0) return { provider: '', model: '' };
  const provider = stored.slice(0, cut).trim().toLowerCase();
  const model = stored.slice(cut + 1).trim();
  if (!isNonblankString(model)) return { provider: '', model: '' };
  if (provider === 'local') return { provider: `${LOCAL_SELECTION_PREFIX}${model}`, model: '' };
  return PROVIDER_SELECTION_IDS.includes(provider) ? { provider, model } : { provider: '', model: '' };
}

// The provider `/image-generation` selected, else the one the legacy `model` spelling named. An explicit
// `provider` always wins, so a document holding both never argues with itself.
function selectedProvider(block) {
  if (isPlainObject(block) && isValidValue(SELECTED_PROVIDER_KEY, block.provider)) return block.provider;
  return legacySelection(block).provider;
}

// The model remembered for one external provider: its own key, else the legacy `model` when that is
// exactly this provider's. "" means nothing is stored, so the provider's own default applies.
function modelForProvider(block, providerId) {
  if (!PROVIDER_SELECTION_IDS.includes(providerId) || !isPlainObject(block)) return '';
  const key = modelKeyFor(providerId);
  if (isValidValue(key, block[key])) return block[key];
  const legacy = legacySelection(block);
  return legacy.provider === providerId ? legacy.model : '';
}

function effortForProvider(block, providerId) {
  if (!PROVIDER_SELECTION_IDS.includes(providerId) || !isPlainObject(block)) return '';
  const key = effortKeyFor(providerId);
  if (isValidValue(key, block[key])) return block[key];
  const legacy = legacySelection(block);
  return legacy.provider === providerId && isValidValue('effort', block.effort) ? block.effort : '';
}

function validateSetting(key, value) {
  if (!isKnownKey(key)) throw new SettingsError('invalid_key');
  if (!isValidValue(key, value)) throw new SettingsError('invalid_value');
  return value;
}

function agentDirectory(env) {
  const configured = env && typeof env.PI_CODING_AGENT_DIR === 'string' ? env.PI_CODING_AGENT_DIR.trim() : '';
  return configured.length > 0 ? configured : path.join(os.homedir(), '.pi', 'agent');
}

function workingDirectory(ctx) {
  const cwd = ctx && typeof ctx.cwd === 'string' ? ctx.cwd.trim() : '';
  return cwd.length > 0 ? cwd : process.cwd();
}

function projectTrusted(ctx) {
  try {
    return Boolean(ctx && typeof ctx.isProjectTrusted === 'function' && ctx.isProjectTrusted());
  } catch {
    return false;
  }
}

// The document path this setting belongs to. Kept public for T12's notice text.
function documentPath({ document = 'global', ctx, env } = {}) {
  if (!DOCUMENT_NAMES.includes(document)) throw new SettingsError('invalid_document');
  if (document === 'global') return path.join(agentDirectory(env), 'settings.json');
  return path.join(workingDirectory(ctx), '.pi', 'settings.json');
}

function readRawDocument(file, fsImpl) {
  let text;
  try {
    if (!fsImpl.existsSync(file)) return {};
    text = fsImpl.readFileSync(file, 'utf8');
  } catch {
    throw new SettingsError('invalid_file');
  }
  if (typeof text !== 'string' || text.trim().length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SettingsError('invalid_file');
  }
  if (!isPlainObject(parsed)) throw new SettingsError('invalid_file');
  return parsed;
}

// The valid keys of one namespace block, with unknown keys and invalid stored values
// ignored. The raw document is never rewritten from this filtered view.
function blockFrom(raw) {
  const block = raw && raw[NAMESPACE];
  if (!isPlainObject(block)) return {};
  const result = {};
  for (const key of SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(block, key) && isValidValue(key, block[key])) {
      result[key] = block[key];
    }
  }
  return result;
}

function readFromDocuments({ ctx, env, fs: fsImpl = fs } = {}) {
  const global = readRawDocument(documentPath({ document: 'global', env }), fsImpl);
  const merged = { ...blockFrom(global) };
  if (projectTrusted(ctx)) {
    const project = readRawDocument(documentPath({ document: 'project', ctx }), fsImpl);
    Object.assign(merged, blockFrom(project));
  }
  return merged;
}

// T31 (S31a): WHERE the selected provider came from, so the caller can keep the two scopes apart
// and replace a dead value in the document that held it. The merged block `readImageSettings`
// returns cannot answer that — Pi's own view is already project over global — so this reads each
// document on its own and reports the value each one holds. It is total: a document that cannot be
// read answers `{}`, because this is a header/write-target read and never a refusal.
function documentSources({ ctx, env, fs: fsImpl = fs } = {}) {
  const blockIn = (document) => {
    try {
      return blockFrom(readRawDocument(documentPath({ document, ctx, env }), fsImpl));
    } catch {
      return {};
    }
  };
  return {
    // The project document is read only when Pi trusts the project (the same rule every other read
    // here follows).
    project: projectTrusted(ctx) ? blockIn('project') : {},
    global: blockIn('global'),
  };
}

// The same two-document read, for the one provider-level key it names.
function providerSources({ ctx, env, fs: fsImpl = fs } = {}) {
  const documents = documentSources({ ctx, env, fs: fsImpl });
  return {
    project: selectedProvider(documents.project),
    global: selectedProvider(documents.global),
  };
}

// The stored block. The documents win for every key they hold (see the header): they are what
// `/image-generation` writes, and Pi's snapshot can still answer the value a pick replaced. The
// snapshot is used for the keys no document carries, and alone when the documents cannot be read.
function readImageSettings({ pi, ctx, env, fs: fsImpl = fs } = {}) {
  const snapshot = hostBlock(pi);
  let documents;
  try {
    documents = readFromDocuments({ ctx, env, fs: fsImpl });
  } catch (error) {
    if (snapshot !== null) return snapshot;
    throw error;
  }
  return snapshot === null ? documents : { ...snapshot, ...documents };
}

// Pi's own merged view of the block, or null when this host offers none it can answer.
function hostBlock(pi) {
  if (!pi || typeof pi.getSettings !== 'function') return null;
  try {
    const settings = pi.getSettings();
    if (isPlainObject(settings)) return blockFrom(settings);
  } catch {
    /* a host that cannot answer offers no snapshot */
  }
  return null;
}

// S7 (image-ux-fixes): the model in effect for one external provider AND the document that supplies
// it, resolved exactly the way the merged block (`global` under `project`) resolves it: the
// structured `<provider>Model` of the project document, else the global one's, then the legacy
// `<provider>:<model>` spelling of the project document, else the global one's. `scope` is "" when no
// document holds that value, so a label never names a document that supplied something else.
function modelSource(documents, providerId) {
  if (!PROVIDER_SELECTION_IDS.includes(providerId)) return { model: '', scope: '' };
  const read = isPlainObject(documents) ? documents : {};
  const blockIn = (name) => (isPlainObject(read[name]) ? read[name] : {});
  const key = modelKeyFor(providerId);
  const structured = (block) => (isValidValue(key, block[key]) ? block[key] : '');
  const legacy = (block) => {
    const selection = legacySelection(block);
    return selection.provider === providerId ? selection.model : '';
  };
  for (const scope of ['project', 'global']) {
    const model = structured(blockIn(scope));
    if (model !== '') return { model, scope };
  }
  for (const scope of ['project', 'global']) {
    const model = legacy(blockIn(scope));
    if (model !== '') return { model, scope };
  }
  return { model: '', scope: '' };
}

// S4 (image-ux-fixes): the ONE rule for whether a stored thinking level is really in effect — it is,
// only while the model the provider routes to REPORTS it, which is what `levels` carries: the list Pi
// reports for that model, or null when this host reports nothing about it. A host that reports
// nothing substantiates nothing, so an absent list (null, undefined, or not a list at all) is no
// evidence either: the level is then not in effect and is not shown. The panel shows a level by this
// rule and the tool prints one by it, so neither can claim a level an image was not generated at.
function effortInEffect(block, providerId, levels) {
  const level = effortForProvider(block, providerId);
  if (level === '') return '';
  return Array.isArray(levels) && levels.includes(level) ? level : '';
}

// Stored values plus the per-call values, which win. Only known, valid keys are merged.
function effectiveImageSettings({ pi, ctx, env, fs: fsImpl = fs, overrides = {} } = {}) {
  const result = { ...readImageSettings({ pi, ctx, env, fs: fsImpl }) };
  if (overrides !== null && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) continue;
      if (!isKnownKey(key)) throw new SettingsError('invalid_key');
      if (!isValidValue(key, value)) throw new SettingsError('invalid_value');
      result[key] = value;
    }
  }
  return result;
}

// --- byte-preserving JSON splice ----------------------------------------------------

function fail() {
  throw new SettingsError('write_failed');
}

function skipWhitespace(text, start) {
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') index += 1;
    else break;
  }
  return index;
}

function parseStringEnd(text, start) {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2;
      continue;
    }
    if (text[index] === '"') return index + 1;
    index += 1;
  }
  fail();
}

function parseValue(text, start) {
  const index = skipWhitespace(text, start);
  const char = text[index];
  if (char === '{') return parseObject(text, index);
  if (char === '[') return parseArray(text, index);
  if (char === '"') return { type: 'string', start: index, end: parseStringEnd(text, index) };
  if (text.startsWith('true', index)) return { type: 'literal', start: index, end: index + 4 };
  if (text.startsWith('false', index)) return { type: 'literal', start: index, end: index + 5 };
  if (text.startsWith('null', index)) return { type: 'literal', start: index, end: index + 4 };
  if (char === '-' || (char >= '0' && char <= '9')) {
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(index));
    if (!match) fail();
    return { type: 'number', start: index, end: index + match[0].length };
  }
  fail();
}

function parseArray(text, start) {
  let index = skipWhitespace(text, start + 1);
  if (text[index] === ']') return { type: 'array', start, end: index + 1, items: [] };
  while (true) {
    const item = parseValue(text, index);
    index = skipWhitespace(text, item.end);
    if (text[index] === ',') {
      index = skipWhitespace(text, index + 1);
      continue;
    }
    if (text[index] === ']') return { type: 'array', start, end: index + 1, items: [] };
    fail();
  }
}

function parseObject(text, start) {
  let index = skipWhitespace(text, start + 1);
  const properties = [];
  if (text[index] === '}') return { type: 'object', start, end: index + 1, properties };
  while (true) {
    index = skipWhitespace(text, index);
    if (text[index] !== '"') fail();
    const keyStart = index;
    const keyEnd = parseStringEnd(text, index);
    let key;
    try {
      key = JSON.parse(text.slice(keyStart, keyEnd));
    } catch {
      fail();
    }
    index = skipWhitespace(text, keyEnd);
    if (text[index] !== ':') fail();
    const value = parseValue(text, skipWhitespace(text, index + 1));
    properties.push({ key, keyStart, keyEnd, valueStart: value.start, valueEnd: value.end });
    index = skipWhitespace(text, value.end);
    if (text[index] === ',') {
      index = skipWhitespace(text, index + 1);
      continue;
    }
    if (text[index] === '}') return { type: 'object', start, end: index + 1, properties };
    fail();
  }
}

function uniqueProperty(objectNode, key) {
  const matches = objectNode.properties.filter((property) => property.key === key);
  if (matches.length > 1) fail();
  return matches[0];
}

function insertProperty(text, objectNode, key, valueText) {
  const property = `${JSON.stringify(key)}: ${valueText}`;
  if (objectNode.properties.length === 0) {
    const at = objectNode.start + 1;
    return `${text.slice(0, at)}${property}${text.slice(at)}`;
  }
  const first = objectNode.properties[0];
  const last = objectNode.properties[objectNode.properties.length - 1];
  const afterOpen = text.slice(objectNode.start + 1, first.keyStart);
  const indent = /(?:\r\n|\n)([ \t]*)$/.exec(afterOpen);
  const newline = afterOpen.includes('\r\n') ? '\r\n' : '\n';
  let insertion;
  if (indent) insertion = `,${newline}${indent[1]}${property}`;
  else if (/[ \t]+$/.test(afterOpen)) insertion = `, ${property}`;
  else insertion = `,${property}`;
  return `${text.slice(0, last.valueEnd)}${insertion}${text.slice(last.valueEnd)}`;
}

function newDocument(key, value) {
  return `{\n  ${JSON.stringify(NAMESPACE)}: {\n    ${JSON.stringify(key)}: ${JSON.stringify(value)}\n  }\n}\n`;
}

// Replace only the value span of `key` in the `imageGeneration` object. The rest of the
// text, including unknown keys and formatting, is copied through untouched.
function spliceSetting(text, key, value) {
  if (typeof text !== 'string' || text.trim().length === 0) return newDocument(key, value);
  try {
    JSON.parse(text);
  } catch {
    fail();
  }
  const rootStart = skipWhitespace(text, 0);
  const root = parseValue(text, rootStart);
  if (root.type !== 'object') fail();
  if (skipWhitespace(text, root.end) !== text.length) fail();

  const blockProperty = uniqueProperty(root, NAMESPACE);
  const valueText = JSON.stringify(value);
  if (!blockProperty) {
    return insertProperty(text, root, NAMESPACE, `{${JSON.stringify(key)}: ${valueText}}`);
  }

  const block = parseValue(text, blockProperty.valueStart);
  if (block.type !== 'object' || block.start !== blockProperty.valueStart || block.end !== blockProperty.valueEnd) fail();
  const target = uniqueProperty(block, key);
  if (!target) return insertProperty(text, block, key, valueText);
  return `${text.slice(0, target.valueStart)}${valueText}${text.slice(target.valueEnd)}`;
}

// Remove the `imageGeneration.<key>` property itself, keeping every other byte. A level that belongs
// to no model this host reports has no valid empty spelling, so it is spliced OUT rather than written
// empty. `null` means the document does not hold the key, so there is nothing to remove.
function spliceRemoval(text, key) {
  if (typeof text !== 'string' || text.trim().length === 0) return null;
  try {
    JSON.parse(text);
  } catch {
    fail();
  }
  const rootStart = skipWhitespace(text, 0);
  const root = parseValue(text, rootStart);
  if (root.type !== 'object') fail();
  if (skipWhitespace(text, root.end) !== text.length) fail();

  const blockProperty = uniqueProperty(root, NAMESPACE);
  if (!blockProperty) return null;
  const block = parseValue(text, blockProperty.valueStart);
  if (block.type !== 'object' || block.start !== blockProperty.valueStart || block.end !== blockProperty.valueEnd) fail();
  const target = uniqueProperty(block, key);
  if (!target) return null;
  const index = block.properties.indexOf(target);
  const previous = block.properties[index - 1];
  const next = block.properties[index + 1];
  if (previous !== undefined) return `${text.slice(0, previous.valueEnd)}${text.slice(target.valueEnd)}`;
  if (next !== undefined) return `${text.slice(0, target.keyStart)}${text.slice(next.keyStart)}`;
  return `${text.slice(0, block.start + 1)}${text.slice(block.end - 1)}`;
}

// --- project path safety and atomic replacement --------------------------------------

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function assertProjectWriteTarget(ctx, file, fsImpl) {
  const cwd = workingDirectory(ctx);
  let root;
  try {
    root = fsImpl.realpathSync(cwd);
  } catch {
    fail();
  }
  const piDirectory = path.join(cwd, '.pi');
  if (fsImpl.existsSync(piDirectory)) {
    let resolved;
    try {
      resolved = fsImpl.realpathSync(piDirectory);
    } catch {
      throw new SettingsError('symlink_refused');
    }
    if (!inside(root, resolved)) throw new SettingsError('symlink_refused');
  }
  if (fsImpl.existsSync(file)) {
    let resolved;
    try {
      resolved = fsImpl.realpathSync(file);
    } catch {
      throw new SettingsError('symlink_refused');
    }
    if (!inside(root, resolved)) throw new SettingsError('symlink_refused');
  }
}

function readTextForWrite(file, fsImpl) {
  try {
    if (!fsImpl.existsSync(file)) return '';
    const text = fsImpl.readFileSync(file, 'utf8');
    return typeof text === 'string' ? text : '';
  } catch {
    fail();
  }
}

function writeTextAtomic(file, text, fsImpl) {
  const directory = path.dirname(file);
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let wrote = false;
  try {
    fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
    wrote = true;
    fsImpl.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    fsImpl.renameSync(temporary, file);
  } catch {
    if (wrote) {
      try {
        fsImpl.unlinkSync(temporary);
      } catch {
        /* a temporary file that cannot be removed is still not the target document */
      }
    }
    throw new SettingsError('write_failed');
  }
}

// Validate one key, then atomically replace the chosen document with a copy that
// changes only that key's value span. Unknown top-level and block keys, line endings
// and formatting are preserved byte for byte. A failure leaves the previous document
// in place.
function writeImageSetting({ document = 'global', key, value, ctx, env, fs: fsImpl = fs } = {}) {
  if (!DOCUMENT_NAMES.includes(document)) throw new SettingsError('invalid_document');
  validateSetting(key, value);
  if (document === 'project' && !projectTrusted(ctx)) throw new SettingsError('untrusted_project');

  const file = documentPath({ document, ctx, env });
  if (document === 'project') assertProjectWriteTarget(ctx, file, fsImpl);
  const text = readTextForWrite(file, fsImpl);
  const next = spliceSetting(text, key, value);
  writeTextAtomic(file, next, fsImpl);
  return { document, path: file, key, value };
}

// S4 (image-ux-fixes): remove one key from the block, so a level no model reports cannot outlive the
// pick that replaced its model. Same document, same byte-preserving splice, same atomic replacement
// as the write; a key the document does not hold leaves the file untouched and answers `removed:
// false`.
function removeImageSetting({ document = 'global', key, ctx, env, fs: fsImpl = fs } = {}) {
  if (!DOCUMENT_NAMES.includes(document)) throw new SettingsError('invalid_document');
  if (!isKnownKey(key)) throw new SettingsError('invalid_key');
  if (document === 'project' && !projectTrusted(ctx)) throw new SettingsError('untrusted_project');

  const file = documentPath({ document, ctx, env });
  if (document === 'project') assertProjectWriteTarget(ctx, file, fsImpl);
  const text = readTextForWrite(file, fsImpl);
  const next = spliceRemoval(text, key);
  if (next === null) return { document, path: file, key, removed: false };
  writeTextAtomic(file, next, fsImpl);
  return { document, path: file, key, removed: true };
}

module.exports = {
  DOCUMENT_NAMES,
  LOCAL_SELECTION_PREFIX,
  NAMESPACE,
  PROVIDER_SELECTION_IDS,
  SELECTED_PROVIDER_KEY,
  SETTING_KEYS,
  SETTING_VALUES,
  SettingsError,
  documentPath,
  documentSources,
  effectiveImageSettings,
  effortForProvider,
  effortInEffect,
  effortKeyFor,
  isValidValue,
  modelForProvider,
  modelKeyFor,
  modelSource,
  providerSources,
  readImageSettings,
  removeImageSetting,
  selectedProvider,
  validateSetting,
  writeImageSetting,
};
