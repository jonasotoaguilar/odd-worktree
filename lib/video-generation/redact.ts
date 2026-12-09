'use strict';
// A resolved credential never leaves through a projected value.
//
// The answer of a stock or music provider is not ours to trust: a provider that echoes the key into
// a title, an author, a licence URL or a media URL would hand it to the model, to `assets.json` and
// to the cache sidecar, where it would outlive the request. Everything an upstream answer
// contributes is passed through here first. Both forms matter: a URL carries the percent-encoded
// one, and a JSON string carries the raw one.
//
// A projected URL that changed under redaction is not usable, so the caller drops that value
// instead of offering a URL this package would then refuse to fetch.

const REPLACEMENT = '[redacted]';

/**
 * The forms a secret takes in text: as written, and as it would appear inside a URL.
 *
 * @param {unknown} secret
 * @returns {string[]}
 */
function secretForms(secret) {
  const text = typeof secret === 'string' ? secret.trim() : '';
  if (text === '') return [];
  const forms = [text];
  try {
    const encoded = encodeURIComponent(text);
    if (encoded !== text) forms.push(encoded);
  } catch {
    // A string that cannot be encoded contributes its raw form only.
  }
  return forms;
}

/**
 * `text` with every secret form replaced, or the value unchanged when it is not a string.
 *
 * @param {unknown} value
 * @param {string[]} forms
 * @returns {unknown}
 */
function redactText(value, forms) {
  if (typeof value !== 'string') return value;
  if (!Array.isArray(forms) || forms.length === 0) return value;
  let text = value;
  for (const form of forms) {
    if (typeof form !== 'string' || form === '') continue;
    if (text.includes(form)) text = text.split(form).join(REPLACEMENT);
  }
  return text;
}

/**
 * A deep copy of `value` with every string redacted. Arrays and plain objects are walked; every
 * other value is returned as it is, because no credential lives in a number or a boolean.
 *
 * @param {unknown} value
 * @param {string[]} forms
 * @returns {unknown}
 */
function redactValue(value, forms) {
  if (!Array.isArray(forms) || forms.length === 0) return value;
  if (typeof value === 'string') return redactText(value, forms);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, forms));
  if (value === null || typeof value !== 'object') return value;
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  const copy = {};
  for (const [key, item] of Object.entries(value)) copy[key] = redactValue(item, forms);
  return copy;
}

/**
 * Whether redaction changed any of `fields` on `before`/`after`: the caller drops the value, because
 * a URL that used to carry the key cannot be fetched once the key is gone.
 *
 * @param {Record<string, unknown>} before
 * @param {Record<string, unknown>} after
 * @param {string[]} fields
 * @returns {boolean}
 */
function changed(before, after, fields) {
  if (before === null || typeof before !== 'object' || after === null || typeof after !== 'object') return false;
  return fields.some((field) => before[field] !== after[field]);
}

module.exports = {
  REPLACEMENT,
  changed,
  redactText,
  redactValue,
  secretForms,
};
