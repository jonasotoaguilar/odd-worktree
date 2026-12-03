'use strict';
// T6/T11 (S7, S8 — image-generation): the image settings block in Pi's own settings
// documents, and the one validated write `/image-model` needs.
//
// This module owns no file of this package. The block is one namespaced key,
// `imageGeneration`, inside Pi's settings document:
// - global: `<agent dir>/settings.json`, where the agent dir is
//   `PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`;
// - project: `<cwd>/.pi/settings.json`, read and written only when Pi reports the
//   project trusted (`ctx.isProjectTrusted()`).
//
// Reading uses `pi.getSettings()[NAMESPACE]` when the host offers it, because Pi has
// already merged global over project and applied overrides. Without that API the two
// documents are read directly, project over global, and an untrusted project document
// is never opened. Per-call values are merged last, so a tool parameter beats a stored
// value. No environment variable supplies a setting value.
//
// Writing is deliberately small for T12: `writeImageSetting()` validates one known key,
// then replaces the chosen document atomically (write a same-directory temporary file,
// then rename). Every other top-level key and every other key in `imageGeneration`
// survives, and a failure before the rename leaves the original document untouched.
// Unknown keys and invalid values are refused rather than stored.
//
// The surface T12 calls:
//   NAMESPACE, SETTING_KEYS
//   readImageSettings({ pi, ctx, env, fs })
//   effectiveImageSettings({ pi, ctx, env, fs, overrides })
//   writeImageSetting({ document, key, value, ctx, env, fs })
//
// `fs` is a test seam; production callers omit it. The functions are synchronous and
// local: nothing here opens a socket or starts a timer.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAMESPACE = 'imageGeneration';

const SETTING_VALUES = Object.freeze({
  save: Object.freeze(['none', 'project', 'global', 'custom']),
  transport: Object.freeze(['subscription', 'images']),
  outputFormat: Object.freeze(['png', 'jpeg', 'webp']),
  background: Object.freeze(['transparent', 'opaque', 'auto']),
});
const STRING_KEYS = Object.freeze(['saveDir', 'model']);
const SETTING_KEYS = Object.freeze([...Object.keys(SETTING_VALUES), ...STRING_KEYS]);

const DOCUMENT_NAMES = Object.freeze(['global', 'project']);

const MESSAGES = Object.freeze({
  invalid_document: 'The image settings target must be `global` or `project`.',
  invalid_key: 'That key is not part of the image settings block.',
  invalid_value: 'That value is not valid for the image settings key.',
  invalid_file: 'The image settings document is not a JSON object, so it was not changed.',
  untrusted_project: 'The project image settings document is used only when Pi trusts this project.',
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
  return isNonblankString(value);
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

// The stored block, as Pi itself resolved it when `pi.getSettings()` exists.
function readImageSettings({ pi, ctx, env, fs: fsImpl = fs } = {}) {
  if (pi && typeof pi.getSettings === 'function') {
    try {
      const settings = pi.getSettings();
      if (isPlainObject(settings)) return blockFrom(settings);
    } catch {
      /* fall through to the documents, which Pi also owns */
    }
  }
  return readFromDocuments({ ctx, env, fs: fsImpl });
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

function writeJsonAtomic(file, document, fsImpl) {
  const directory = path.dirname(file);
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let wrote = false;
  try {
    fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
    wrote = true;
    fsImpl.writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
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

// Validate one key, then atomically replace the chosen document with the same document
// plus that key. Unknown top-level and block keys are preserved; a failure leaves the
// previous document in place.
function writeImageSetting({ document = 'global', key, value, ctx, env, fs: fsImpl = fs } = {}) {
  if (!DOCUMENT_NAMES.includes(document)) throw new SettingsError('invalid_document');
  validateSetting(key, value);
  if (document === 'project' && !projectTrusted(ctx)) throw new SettingsError('untrusted_project');

  const file = documentPath({ document, ctx, env });
  const raw = readRawDocument(file, fsImpl);
  const block = raw[NAMESPACE];
  if (block !== undefined && !isPlainObject(block)) throw new SettingsError('invalid_file');
  const next = {
    ...raw,
    [NAMESPACE]: { ...(block ?? {}), [key]: value },
  };
  writeJsonAtomic(file, next, fsImpl);
  return { document, path: file, key, value };
}

module.exports = {
  DOCUMENT_NAMES,
  NAMESPACE,
  SETTING_KEYS,
  SETTING_VALUES,
  SettingsError,
  documentPath,
  effectiveImageSettings,
  isValidValue,
  readImageSettings,
  validateSetting,
  writeImageSetting,
};
