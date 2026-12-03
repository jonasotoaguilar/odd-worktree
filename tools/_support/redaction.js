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

const { ImageAuthError } = require('../../lib/image-generation/auth.js');

/**
 * What a rendered diagnostic must never carry:
 * - the synthetic credentials the suites build (`synthetic-…`),
 * - a JWT, a PKCE verifier or a challenge: every one is a long base64url run, and a JWT begins `eyJ`,
 * - a whole error object (its `ImageAuthError:`/`Error:` header and the stack frames below it),
 * - a raw refusal sentence (`Run /login …`) instead of a boolean about it,
 * - a native socket failure, which is the one shape that carries `errno`, `address` and a syscall.
 */
const CREDENTIAL_MARKERS = Object.freeze([
  'synthetic-access-token',
  'synthetic-refresh-token',
  'eyJ',
  'Error:',
  'ImageAuthError',
  'at async ',
  'Run /login ',
  'image generation needs',
  'EADDRINUSE',
  'ERR_SOCKET',
  'errno',
]);

// A long unbroken base64url run: a verifier, a challenge, a token. Fixed words do not reach this
// length, so it flags a secret without flagging a sentence.
const HIGH_ENTROPY = /[A-Za-z0-9_-]{40,}/;

/**
 * The first marker a text carries, or `null`. A boolean question: callers assert on the answer, so
 * a failing expectation renders `true`/`false` and never the text it was asked about.
 */
function leakReason(text) {
  if (typeof text !== 'string' || text === '') return null;
  for (const marker of CREDENTIAL_MARKERS) {
    if (text.includes(marker)) return marker;
  }
  return HIGH_ENTROPY.test(text) ? 'high-entropy run' : null;
}

/** `true` when the text carries no marker. */
function hasNoSecret(text) {
  return leakReason(text) === null;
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

/**
 * Assertion validator for one refusal from this module: the module's own type and code, the fixed
 * sentence, and no field a native or stack-bearing error would carry. Returns `true`, so it can be
 * handed straight to `assert.throws`/`assert.rejects`.
 *
 * Every comparison below is against a boolean or a constant name, so a failure prints
 * `false !== true` — never the message, the stack or the error object it is checking.
 */
function assertSanitized(error, options = {}) {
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
  assertSanitized,
  hasNoSecret,
  leakReason,
  shape,
};
