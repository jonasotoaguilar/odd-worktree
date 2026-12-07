'use strict';
// Support for the image suites (S14): ONE definition of "sanitized" and of "a credential marker".
//
// Why this module exists: an assertion that prints a credential on failure turns a red suite into a
// leak — into a terminal, a CI log and a transcript. Every suite that asserts on a refusal, a
// credential or an error therefore compares a BOOLEAN or a derived shape and never the value
// itself, and it says so through these helpers instead of writing a fifteenth ad-hoc comparison.
//
// `CREDENTIAL_MARKERS` is also what the diagnostic census scans for: the census forces each
// assertion in a suite to fail and reports every rendered value that still carries one of these.

const { ImageAuthError } = require('../../lib/image-generation/auth.ts');

/**
 * What a rendered VALUE must never carry:
 * - the synthetic credentials the suites build (`synthetic-…`),
 * - a JWT, a PKCE verifier or a challenge: every one is a long base64url run, and a JWT begins `eyJ`,
 * - a whole error object (its `ImageAuthError:`/`Error:` header and the stack frames below it),
 * - a native socket failure, which is the one shape that carries `errno`, `address` and a syscall.
 */
const CREDENTIAL_MARKERS = Object.freeze([
  'synthetic-access-token',
  'synthetic-refresh-token',
  'eyJ',
  'Error:',
  'ImageAuthError',
  'at async ',
  'EADDRINUSE',
  'ERR_SOCKET',
  'errno',
]);

/**
 * A RAW sentence where a boolean about it belongs. Kept apart from the credential markers because a
 * refusal's own fixed sentence legitimately contains one: `hasNoSecret` asks the narrow question
 * (no credential), the census asks both.
 */
const MESSAGE_MARKERS = Object.freeze(['Run /login ', 'image generation needs', 'Image login ']);

// A long unbroken base64url run: a verifier, a challenge, a token. Fixed words do not reach this
// length, so it flags a secret without flagging a sentence.
const HIGH_ENTROPY = /[A-Za-z0-9_-]{40,}/;

function firstMarker(text, markers) {
  for (const marker of markers) {
    if (text.includes(marker)) return marker;
  }
  return null;
}

/** The first mark a rendered value carries — credential, secret or raw sentence — or `null`. */
function leakReason(text) {
  if (typeof text !== 'string' || text === '') return null;
  return firstMarker(text, CREDENTIAL_MARKERS)
    || (HIGH_ENTROPY.test(text) ? 'high-entropy run' : null)
    || firstMarker(text, MESSAGE_MARKERS);
}

/** `true` when the text carries no credential and no secret — a fixed sentence may be passed. */
function hasNoSecret(text) {
  if (typeof text !== 'string' || text === '') return true;
  return firstMarker(text, CREDENTIAL_MARKERS) === null && HIGH_ENTROPY.test(text) === false;
}

/**
 * The shape of a value, never its contents: its type and the keys it carries. This is what a suite
 * compares when it needs to pin a structure that holds a credential.
 */
function shape(value) {
  if (value === null) return { type: 'null' };
  if (Array.isArray(value)) return { type: 'array', size: value.length };
  if (typeof value === 'object') {
    const keys = [];
    for (const key of Object.keys(value)) keys.push(key);
    keys.sort();
    return { type: 'object', keys };
  }
  return { type: typeof value };
}

function labelOf(label, fallback) {
  return typeof label === 'string' && label !== '' ? label : fallback;
}

// The one diagnostic a text comparison may print: how long each side is and where they part. It is
// exactly enough to find a changed sentence and never enough to carry the sentence, a token, a
// stack or a path.
function textDifference(actual, expected) {
  const actualIsText = typeof actual === 'string';
  const expectedIsText = typeof expected === 'string';
  const parts = [`expected ${expectedIsText ? expected.length : 'a non-string'} characters`, `got ${actualIsText ? actual.length : 'a non-string'}`];
  if (actualIsText && expectedIsText) {
    const limit = Math.min(actual.length, expected.length);
    let at = 0;
    while (at < limit && actual[at] === expected[at]) at += 1;
    parts.push(`first difference at offset ${at}`);
  }
  return parts.join(', ');
}

/**
 * Pin a text EXACTLY as `assert.equal` would — a changed sentence still fails — while never
 * printing either side: the diagnostic reports the lengths and the first offset that differs.
 */
function assertSameText(actual, expected, label) {
  if (typeof actual === 'string' && typeof expected === 'string' && actual === expected) return true;
  throw new Error(`${labelOf(label, 'text')}: the text changed (${textDifference(actual, expected)})`);
}

/** Pin a text against a fixed pattern, without printing the text or the pattern. */
function assertTextMatches(actual, pattern, label) {
  let matched = false;
  if (typeof actual === 'string' && pattern instanceof RegExp) {
    pattern.lastIndex = 0;
    matched = pattern.test(actual) === true;
  }
  if (matched) return true;
  throw new Error(`${labelOf(label, 'text')}: the text does not match the expected pattern`);
}

/** Pin that a text does NOT match a pattern, without printing either. */
function assertTextOmits(actual, pattern, label) {
  let matched = false;
  if (typeof actual === 'string' && pattern instanceof RegExp) {
    pattern.lastIndex = 0;
    matched = pattern.test(actual) === true;
  }
  if (typeof actual === 'string' && pattern instanceof RegExp && matched === false) return true;
  throw new Error(`${labelOf(label, 'text')}: the text matches a pattern it must not`);
}

/**
 * Assertion validator for one refusal from this module: the module's own type and code, the fixed
 * sentence, and no field a native or stack-bearing error would carry. Returns `true`, so it can be
 * handed straight to `assert.throws`/`assert.rejects`.
 *
 * Every comparison below is against a boolean or a constant name, so a failure prints
 * `false !== true` — never the message, the stack or the error object it is checking.
 */
function assertSanitized(error, options: { expectedMessage?: string; code?: string; name?: string } = {}) {
  const { expectedMessage, code = 'login_failed', name } = options;
  const refused = error instanceof ImageAuthError;
  const codeMatches = refused && error.code === code;
  const messageMatches = expectedMessage === undefined || (refused && error.message === expectedMessage);
  const hasNoStack = refused && error.stack === undefined;
  const hasNoNativeFields = refused && !('errno' in error) && !('address' in error) && !('syscall' in error);
  const nameMatches = name === undefined || (refused && error.name === name);
  // The three facts that decide it, as ONE boolean, so no branch above can print the error.
  const ok = refused && codeMatches && messageMatches && hasNoStack && hasNoNativeFields && nameMatches;
  if (!ok) {
    // The failure names WHICH rule broke, and never what it saw.
    const broken = [];
    if (!refused) broken.push('own type');
    if (!codeMatches) broken.push('fixed code');
    if (!messageMatches) broken.push('fixed sentence');
    if (!hasNoStack) broken.push('stack');
    if (!hasNoNativeFields) broken.push('native fields');
    if (!nameMatches) broken.push('name');
    throw new Error(`a sanitized refusal is expected; broken: ${broken.join(', ')}`);
  }
  return true;
}

module.exports = {
  CREDENTIAL_MARKERS,
  assertSameText,
  assertSanitized,
  assertTextMatches,
  assertTextOmits,
  hasNoSecret,
  leakReason,
  shape,
};
