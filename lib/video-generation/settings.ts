'use strict';
// T10 (S8 — video-generation): the `videoGeneration` block in Pi's own settings documents.
//
// This module owns no file of this package. The block is one namespaced key, `videoGeneration`,
// inside Pi's settings document:
// - global: `<agent dir>/settings.json`, where the agent dir is `PI_CODING_AGENT_DIR` when set,
//   else `~/.pi/agent`;
// - project: `<cwd>/.pi/settings.json`, read and written only when Pi reports the project trusted
//   (`ctx.isProjectTrusted()`).
//
// Reading asks the host first: `pi.getSettings()[NAMESPACE]` is the block as Pi itself resolved it.
// Without that API the two documents are read directly, PROJECT OVER GLOBAL, and an untrusted
// project document is never opened. No environment variable supplies a setting value.
//
// The block holds one string key per catalog section — `video`, `tts`, `music`, `engine` — and each
// value must be an option id OF THAT SECTION (`sections.isOption`). A value stored under the wrong
// section, an unknown option, a non-string or an unknown key is ignored on read and refused on
// write: a wrong setting is never guessed at, and it is never turned into a different option.
//
// Writing is BYTE PRESERVING for everything it does not change. The write parses only enough JSON
// structure to locate the namespace block and the one value span, then splices that span.
// Neighbouring keys, unknown block keys, CRLF, indentation, escapes, numeric spellings and the key
// ORDER stay byte-identical; the document is never reserialized. A duplicate key or duplicate block
// for what the write touches, a non-object block, malformed JSON or any other ambiguous structure is
// refused with `write_failed` instead of guessed at. The final replacement is atomic: write a
// same-directory temporary file, then rename it, so a reader never sees half a document and a
// failed write leaves the previous one in place.
//
// A project write refuses to pass through a symlink that leaves the project: the real path of
// `<cwd>/.pi` (and an existing settings file) must stay inside the resolved project root. Otherwise
// nothing is written and the error says why.
//
// The surface `/video-generation`, the tools and `resolve.ts` call:
//   NAMESPACE, SETTING_KEYS, documentPath
//   readVideoSettings({ pi, ctx, env, fs })
//   readVideoSettingScopes({ ctx, env, fs })
//   writeVideoSetting({ document, key, value, ctx, env, fs })
//
// `fs` is a test seam; production callers omit it. The functions are synchronous and local: nothing
// here opens a socket or starts a timer. The settings plumbing (paths, splice, atomic rename) is the
// one `lib/image-generation/settings.ts` already owns for its own namespace; that module exports
// `documentPath` and `DOCUMENT_NAMES` but not its splice, so the splice below mirrors it exactly
// with a different vocabulary, and the two namespaces stay independent documents keys.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');
const { DOCUMENT_NAMES, documentPath } = require('../image-generation/settings.ts');
const { isOption, sectionIds } = require('./sections.ts');

const NAMESPACE = 'videoGeneration';
const SETTING_KEYS = sectionIds;

const MESSAGES = Object.freeze({
  invalid_document: 'The video settings target must be `global` or `project`.',
  invalid_key: 'That key is not one of the video generation sections.',
  invalid_value: 'That value is not an option of that video generation section.',
  invalid_file: 'The video settings document is not a JSON object.',
  untrusted_project: 'The project video settings document is used only when Pi trusts this project.',
  symlink_refused: 'The project video settings path resolves outside the project, so it was not written.',
  write_failed: 'The video settings document could not be written; the previous document is unchanged.',
});

function refuse(code) {
  throw new WorkspaceError(code, MESSAGES[code]);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isKnownSection(key) {
  return typeof key === 'string' && SETTING_KEYS.includes(key);
}

// A stored value is valid only when it is an option OF the section it is stored under.
function isValidValue(key, value) {
  return isKnownSection(key) && isOption(key, value);
}

function validateSetting(key, value) {
  if (!isKnownSection(key)) refuse('invalid_key');
  if (!isValidValue(key, value)) refuse('invalid_value');
  return value;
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

function readRawDocument(file, fsImpl) {
  let text;
  try {
    if (!fsImpl.existsSync(file)) return {};
    text = fsImpl.readFileSync(file, 'utf8');
  } catch {
    refuse('invalid_file');
  }
  if (typeof text !== 'string' || text.trim().length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    refuse('invalid_file');
  }
  if (!isPlainObject(parsed)) refuse('invalid_file');
  return parsed;
}

// The valid key/value pairs of one namespace block, with unknown keys and invalid stored values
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

// The host object Pi hands a command, plus the file system seam a suite injects. Every member is
// optional: a host that offers none of them still reads the global document.
type SettingsReadOptions = { pi?: any; ctx?: any; env?: NodeJS.ProcessEnv; fs?: any };

// The write takes the same host seams plus the one key and its option value.
type SettingsWriteOptions = SettingsReadOptions & { document?: string; key?: string; value?: string };

function readFromDocuments({ ctx, env, fs: fsImpl = fs }: SettingsReadOptions = {}) {
  const global = readRawDocument(documentPath({ document: 'global', env }), fsImpl);
  const merged = { ...blockFrom(global) };
  if (projectTrusted(ctx)) {
    const project = readRawDocument(documentPath({ document: 'project', ctx }), fsImpl);
    Object.assign(merged, blockFrom(project));
  }
  return merged;
}

// The stored block, as Pi itself resolved it when `pi.getSettings()` exists, else project over
// global from the two documents. An unset key is simply absent.
function readVideoSettings({ pi, ctx, env, fs: fsImpl = fs }: SettingsReadOptions = {}) {
  if (pi && typeof pi.getSettings === 'function') {
    try {
      const hostSettings = pi.getSettings();
      if (isPlainObject(hostSettings)) return blockFrom(hostSettings);
    } catch {
      /* fall through to the documents, which Pi also owns */
    }
  }
  return readFromDocuments({ ctx, env, fs: fsImpl });
}

/**
 * The document that stores each key, on its own: `{ video: 'global' | 'project', … }`.
 *
 * The merged read above answers the VALUE, never where it came from, and `/video-generation`'s
 * header has to say which document supplied the default. This is the smallest read that answers
 * that: each document is read by itself, a key the trusted project document holds is `project`,
 * anything else the global document holds is `global`, and a key neither document holds (or a value
 * that is not an option of its section) is absent — a scope is never guessed. The merge itself is
 * untouched, so nothing here can change which value a caller reads.
 *
 * A host that answers the merged block itself (`pi.getSettings()`) is not consulted: that block does
 * not say which document a key lives in, and this read states nothing it cannot prove.
 */
function readVideoSettingScopes({ ctx, env, fs: fsImpl = fs }: SettingsReadOptions = {}) {
  const scopes = {};
  const global = blockFrom(readRawDocument(documentPath({ document: 'global', env }), fsImpl));
  for (const key of Object.keys(global)) scopes[key] = 'global';
  if (projectTrusted(ctx)) {
    const project = blockFrom(readRawDocument(documentPath({ document: 'project', ctx }), fsImpl));
    for (const key of Object.keys(project)) scopes[key] = 'project';
  }
  return scopes;
}

// --- byte-preserving JSON splice (mirrors lib/image-generation/settings.ts) -----------

function fail() {
  refuse('write_failed');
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

// Replace only the value span of `key` in the `videoGeneration` object. The rest of the text,
// including unknown keys and formatting, is copied through untouched.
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
  if (block.type !== 'object' || block.start !== blockProperty.valueStart || block.end !== blockProperty.valueEnd) {
    fail();
  }
  const target = uniqueProperty(block, key);
  if (!target) return insertProperty(text, block, key, valueText);
  return `${text.slice(0, target.valueStart)}${valueText}${text.slice(target.valueEnd)}`;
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
      refuse('symlink_refused');
    }
    if (!inside(root, resolved)) refuse('symlink_refused');
  }
  if (fsImpl.existsSync(file)) {
    let resolved;
    try {
      resolved = fsImpl.realpathSync(file);
    } catch {
      refuse('symlink_refused');
    }
    if (!inside(root, resolved)) refuse('symlink_refused');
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
    refuse('write_failed');
  }
}

// Validate one section key against its own option list, then atomically replace the chosen document
// with a copy that changes only that key's value span. Unknown top-level and block keys, line
// endings and formatting are preserved byte for byte. A failure leaves the previous document in
// place, so `{ document, path, key, value }` is the only success a caller ever sees.
function writeVideoSetting({ document = 'global', key, value, ctx, env, fs: fsImpl = fs }: SettingsWriteOptions = {}) {
  if (!DOCUMENT_NAMES.includes(document)) refuse('invalid_document');
  validateSetting(key, value);
  if (document === 'project' && !projectTrusted(ctx)) refuse('untrusted_project');

  const file = documentPath({ document, ctx, env });
  if (document === 'project') assertProjectWriteTarget(ctx, file, fsImpl);
  const text = readTextForWrite(file, fsImpl);
  const next = spliceSetting(text, key, value);
  writeTextAtomic(file, next, fsImpl);
  return { document, path: file, key, value };
}

module.exports = {
  NAMESPACE,
  SETTING_KEYS,
  documentPath,
  readVideoSettingScopes,
  readVideoSettings,
  writeVideoSetting,
};
