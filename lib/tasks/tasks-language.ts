'use strict';
// files-tasks-prompts S10: the language a brief is written in — ONE persisted document, read
// synchronously by the panel header and by every dispatch that builds a brief.
//
// WHERE IT LIVES. The shell API's own store, the same one `lib/user-identity.js` writes: plugin id
// `odd-worktree` → document key `language` → `{ schema: 1, language: 'es' | 'en' }`. It is read
// through the shell API's published object (`shellApi()`, `lib/file-card-resolver.js`), which is
// what lets a paint ask it, and it survives a restart of Pi like the stored name does.
//
// WHAT A MISSING DOCUMENT MEANS (S10). `es`: the Spanish brief is the default the human asked for.
// A missing, malformed, wrong-version or unreadable document — and a session with no published
// shell API at all — answers the same `es`, never a guess and never a throw. With no store there is
// nothing to write either, so a session without a shell API reads the default and persists nothing,
// and the header never claims a language the next dispatch would not use.
//
// A WRITE KEEPS EVERYTHING ELSE. Only this one key of the `odd-worktree` document is set, so the
// `identity` and `modules` documents beside it are never disturbed, and the keys an existing
// language document already carries are kept as they are.
//
// The store name is the literal `lib/modules.js` owns (that module keeps the one store name for
// this package), repeated here with this comment rather than exported from there.

const { shellApi } = require('../files/file-card-resolver.ts');

const OWN_STORE = 'odd-worktree';
const LANGUAGE_KEY = 'language';
const LANGUAGE_SCHEMA = 1;
/** S10: the language a dispatch uses until the person picks the other one, and after any doubt. */
const DEFAULT_LANGUAGE = 'es';
const LANGUAGES = Object.freeze(['es', 'en']);

/** The language a value names, or `undefined` for anything else. Never throws. */
function normalizeTaskLanguage(value) {
  return typeof value === 'string' && LANGUAGES.includes(value) ? value : undefined;
}

// `api` is the store seam: `undefined` asks the published shell API, and an explicit value (a fake
// in a test, a caller's own object) is used as it is.
function resolveApi(api) {
  return api === undefined ? shellApi() : api;
}

// The store `lib/modules.js` creates, or `null` when the api cannot make one.
function storeOf(api) {
  if (api === null || typeof api !== 'object' || typeof api.createStore !== 'function') return null;
  return api.createStore(OWN_STORE);
}

// A store this module can actually persist into: one it got back, with the read a write must make
// room for and the write itself. Everything else is no store, exactly as `null` is.
function isWritableStore(store) {
  return store !== null && typeof store === 'object'
    && typeof store.get === 'function' && typeof store.set === 'function';
}

// A store can answer that shape and still refuse the write — a path that is a directory (`EISDIR`),
// a volume gone read-only. That refusal cannot be known before it happens, so it is REMEMBERED once
// it does, against the api that produced it (this session's shell API), and the key stops being
// offered. The set is weak: an api the shell replaced is forgotten with it, and one broken store
// never takes the key away from another.
const REFUSED_WRITES = new WeakSet();

function rememberRefusedWrite(api) {
  if (api !== null && (typeof api === 'object' || typeof api === 'function')) REFUSED_WRITES.add(api);
}

// The `language` document, or `undefined` for every shape that is not an object.
function storedDocument(store) {
  const stored = store.get(LANGUAGE_KEY, undefined);
  return stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : undefined;
}

/**
 * The language in effect right now: the stored one, or `es` for everything else. Never throws.
 *
 * `api` is optional: absent, it is the published shell API, which is also how a paint asks.
 */
function readTaskLanguage(api) {
  try {
    const store = storeOf(resolveApi(api));
    if (store === null) return DEFAULT_LANGUAGE;
    const document = storedDocument(store);
    if (document === undefined || document.schema !== LANGUAGE_SCHEMA) return DEFAULT_LANGUAGE;
    return normalizeTaskLanguage(document.language) || DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

/**
 * Whether the toggle could persist at all — asked BEFORE the key is offered, so a panel never
 * advertises a key that would leave the language where it was. A READ: no document is made and
 * nothing is written, so a paint asks it every time. `api` is optional the way every other reader's
 * is: absent, it is the published shell API. A session whose shell publishes no store, one whose
 * `createStore` refuses or throws, a store with no `get`/`set`, and an api whose write already
 * threw in this session all answer `false`.
 *
 * WHAT IT CANNOT KNOW: a store that reports itself writable and then refuses is only discoverable
 * at the first write. Until then the key is offered honestly; the write records the refusal, so the
 * next paint stops offering it.
 * Never throws.
 */
function canWriteTaskLanguage(api) {
  try {
    const target = resolveApi(api);
    if (REFUSED_WRITES.has(target)) return false;
    return isWritableStore(storeOf(target));
  } catch {
    return false;
  }
}

/**
 * Persist one language, keeping every other document of the store. Answers `true` when it wrote
 * and `false` for a language that is not one, an api with no store, or a store that threw instead
 * of writing — so a caller never promises a write that did not happen. A throw is remembered: the
 * language stays where it was and `canWriteTaskLanguage` answers `false` from then on. Never throws.
 */
function writeTaskLanguage(api, value) {
  const target = resolveApi(api);
  try {
    const language = normalizeTaskLanguage(value);
    if (language === undefined) return false;
    const store = storeOf(target);
    if (store === null) return false;
    const existing = storedDocument(store);
    store.set(LANGUAGE_KEY, { ...(existing === undefined ? {} : existing), schema: LANGUAGE_SCHEMA, language });
    return true;
  } catch {
    rememberRefusedWrite(target);
    return false;
  }
}

/**
 * Flip the language and answer the one now in effect — which is the one the document states, so a
 * toggle that could not persist (no shell API, a store that refuses) answers the old language
 * instead of a value that would vanish on the next paint. Never throws.
 */
function toggleTaskLanguage(api) {
  const target = resolveApi(api);
  const next = readTaskLanguage(target) === 'en' ? 'es' : 'en';
  return writeTaskLanguage(target, next) ? next : readTaskLanguage(target);
}

/** The language the running process has stored right now. Never throws. */
function currentTaskLanguage() {
  return readTaskLanguage(undefined);
}

/** Flip the stored language and answer the one now in effect. Never throws. */
function toggleCurrentTaskLanguage() {
  return toggleTaskLanguage(undefined);
}

module.exports = {
  DEFAULT_LANGUAGE,
  canWriteTaskLanguage,
  currentTaskLanguage,
  normalizeTaskLanguage,
  readTaskLanguage,
  toggleCurrentTaskLanguage,
  toggleTaskLanguage,
  writeTaskLanguage,
};
