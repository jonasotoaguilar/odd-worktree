'use strict';
// T1 (S4 — video-generation): the `google` option of the `tts` section, Cloud Text-to-Speech.
//
// What this module owns: ONE synchronous call, the voice families that carry a free monthly
// allowance, the 5,000-byte input bound Google states, and the fixed sentences of a refusal. The
// narration module owns the provider list and the section loop and calls in here for the voice
// check, the wire and the provenance of one section.
//
// The wire:
// - `POST https://texttospeech.googleapis.com/v1/text:synthesize`, the host FIXED in code, with the
//   key in the `x-goog-api-key` header and never in the URL — a credential cannot move this request
//   to another host, cannot reach a sentence, a log, an entry or a sidecar, and `redirect: 'error'`
//   makes `fetch` refuse a redirect instead of following it.
// - The body is `{input: {text}, voice: {languageCode, name}, audioConfig: {audioEncoding: 'MP3'}}`
//   and the answer is `{audioContent}`, a BASE64 string of the audio bytes. `MP3` is the encoding
//   the pipeline already accepts from ElevenLabs, and the pieces of a split section are joined by
//   byte concatenation, which MP3 frames allow, so ONE section stays the ONE cache entry the
//   narration contract states. `LINEAR16` is refused by construction: the narration contract names
//   an audio file by its RIFF header, so a WAV would need a header rewritten per part, and no part
//   of this slice does that.
//
// The voice is the person's choice and this module never invents one. Its name has the shape
// `<language>-<family>-<variant>` (`en-US-Standard-A`, `en-US-Neural2-C`, `es-US-Chirp3-HD-Aoede`):
// the language is the first two segments, the variant the last one, and the family everything
// between them. A family is accepted only when Google gives it a free monthly allowance, each its
// own: Standard and WaveNet 4 million characters, Neural2, Studio, Polyglot and Chirp3-HD 1 million.
// Gemini TTS and the instant custom voices have no free allowance, and neither has any other family,
// so all of them are refused with ONE fixed sentence that names the family — before any request is
// made.
//
// Google accepts at most 5,000 BYTES of input per request, SSML tags included, so a longer section
// is split at sentence boundaries, counted in UTF-8: never inside a word and never above the limit.
// A single sentence past the limit is refused whole, with its own fixed sentence, rather than cut.
//
// NOT VERIFIED, because this repository has no network and no service account: the endpoint, the
// `x-goog-api-key` header, the `MP3`/`LINEAR16` encoding names and the voice-name pattern are the
// shape Google documents and the parent read from its reference. The voice list endpoint is where a
// name would be validated against the live catalog; this module validates the documented shape only.

const redact = require('./redact.ts');
const { WorkspaceError } = require('./errors.ts');

const SYNTHESIZE_URL = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const KEY_HEADER = 'x-goog-api-key';
const CONTENT_TYPE = 'application/json';
const AUDIO_ENCODING = 'MP3';

// Google's own bound: 5,000 bytes of input per request.
const MAX_INPUT_BYTES = 5000;

// The largest JSON answer this wire reads. The audio of a 5,000-byte request is far below it, and
// base64 inflates by a third, so this is a runaway bound rather than a size this module expects.
const MAX_JSON_BYTES = 16 * 1024 * 1024;

// `<language>-<family>-<variant>`: the language is two or three letters and a region, the family is
// every segment before the last one, and the variant is the last one.
const VOICE_NAME = /^([a-z]{2,3}-[A-Z]{2})-([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)-([A-Za-z0-9]+)$/;

// The two allowances Google publishes per family.
const FAMILY_ALLOWANCE = Object.freeze({
  FourM: '4 million characters',
  OneM: '1 million characters',
});

// The families with a free monthly allowance, each its own, in the order the refusal names them.
const FREE_FAMILIES = Object.freeze([
  Object.freeze({ id: 'Standard', allowance: FAMILY_ALLOWANCE.FourM }),
  Object.freeze({ id: 'WaveNet', allowance: FAMILY_ALLOWANCE.FourM }),
  Object.freeze({ id: 'Neural2', allowance: FAMILY_ALLOWANCE.OneM }),
  Object.freeze({ id: 'Studio', allowance: FAMILY_ALLOWANCE.OneM }),
  Object.freeze({ id: 'Polyglot', allowance: FAMILY_ALLOWANCE.OneM }),
  Object.freeze({ id: 'Chirp3-HD', allowance: FAMILY_ALLOWANCE.OneM }),
]);

// The family names of the two products that are refused by name rather than by their shape: a
// Gemini TTS model id and an instant custom voice id are not voice names.
const REFUSED_FAMILIES = Object.freeze([
  Object.freeze({ pattern: /gemini/iu, family: 'Gemini TTS' }),
  Object.freeze({ pattern: /instant|custom/iu, family: 'instant custom voice' }),
]);

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// ONE fixed sentence per refusal. Nothing a caller or an upstream answer wrote is formatted in,
// except the FAMILY name, which the refusal has to name so the person can choose another one.
const MESSAGES = Object.freeze({
  google_voice_invalid: 'A Google voice must be one voice name of the form <language>-<family>-<variant>, for example en-US-Neural2-C.',
  family_refused: (family) => `The ${family} voice family of Google has no free monthly allowance, so nothing was narrated; choose Standard, WaveNet, Neural2, Studio, Polyglot or Chirp3-HD.`,
  google_sentence_too_long: 'One sentence of this section is longer than the 5,000 bytes a Google request accepts, so nothing was narrated; split it into shorter sentences.',
  fetch_failed: 'Google narration could not reach its service.',
  unauthorized: 'Google refused the API key (401); store a valid key with /login.',
  forbidden: 'Google refused the request (403); check the account and its key with /login.',
  bad_request: 'Google refused the request (400); check the voice and the text with /video-generation.',
  rate_limited: 'Google is rate limiting requests (429); narrate again later.',
  server_error: 'Google reported a server error (5xx); narrate again later.',
  http_failed: 'Google answered a status narration does not accept.',
  body_too_large: 'Google answered more bytes than narration accepts, so nothing was kept.',
  body_invalid: 'Google answered no audio bytes, so nothing was kept.',
  response_invalid: 'Google answered something narration does not read as audio.',
});

function refusal(code) {
  const message = MESSAGES[code];
  return new WorkspaceError(code, typeof message === 'string' ? message : MESSAGES.response_invalid);
}

function familyRefusal(family) {
  return new WorkspaceError('google_family_refused', MESSAGES.family_refused(family));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8');
}

// The free family a name or a family id stands for, whatever the case of its letters.
function freeFamilyOf(value) {
  if (typeof value !== 'string' || value === '') return null;
  const wanted = value.toLowerCase();
  return FREE_FAMILIES.find((family) => family.id.toLowerCase() === wanted) ?? null;
}

// The three parts of a voice name, or `null` when the name is not that shape at all.
function voiceParts(voice) {
  if (typeof voice !== 'string') return null;
  const parts = VOICE_NAME.exec(voice);
  if (parts === null) return null;
  return Object.freeze({ languageCode: parts[1], family: parts[2], name: voice });
}

// The family a name that is NOT a voice name stands for, when it is one of the two refused
// products; otherwise nothing, which is a name this module cannot read as a voice at all.
function refusedFamilyOf(voice) {
  if (typeof voice !== 'string') return null;
  const row = REFUSED_FAMILIES.find((entry) => entry.pattern.test(voice));
  return row === undefined ? null : row.family;
}

// The one voice check, before anything is spent: the shape, then the family's free allowance.
function checkedVoice(voice) {
  const parts = voiceParts(voice);
  if (parts === null) {
    const refused = refusedFamilyOf(voice);
    if (refused !== null) throw familyRefusal(refused);
    throw refusal('google_voice_invalid');
  }
  const family = freeFamilyOf(parts.family);
  if (family === null) throw familyRefusal(parts.family);
  return Object.freeze({ languageCode: parts.languageCode, family: family.id, name: parts.name });
}

// The allowance note of one free family, and `null` for a family this module does not know.
function allowanceSentence(family) {
  const row = freeFamilyOf(family);
  if (row === null) return null;
  return `Google's free allowance is ${row.allowance} per voice family per month (${row.id}); going past it is billed by Google.`;
}

// The confirmation of one narration: what it spent, and what the allowance is. The voice and the
// family travel through `redact.ts` first, because they are the caller's own text and a credential
// repeated inside it must not reach the model.
function confirmationLines({ key, voice, family, characters }) {
  const forms = redact.secretForms(key);
  const recordedVoice = redact.redactText(voice, forms);
  const recordedFamily = redact.redactText(family, forms);
  const lines = [`Google narrated ${characters} characters with the ${recordedFamily} voice family (${recordedVoice}).`];
  const allowance = allowanceSentence(recordedFamily);
  if (allowance !== null) lines.push(allowance);
  return lines;
}

// --- the 5,000-byte split --------------------------------------------------------------------

// A sentence ends at its terminal punctuation followed by a space or the end of the text, or at a
// line break: the marks piper listens to, so a split never falls inside a word.
const SENTENCE_END = /[.!?…]+(?=\s|$)|\n/gu;

function sentencesOf(text) {
  const sentences = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const sentence = text.slice(start, match.index + match[0].length).trim();
    if (sentence !== '') sentences.push(sentence);
    start = match.index + match[0].length;
  }
  const rest = text.slice(start).trim();
  if (rest !== '') sentences.push(rest);
  return sentences;
}

/**
 * The parts of ONE section, each at or below the byte limit, split at sentence boundaries only.
 * A single sentence past the limit is refused whole: the sentence is never cut.
 */
function splitForLimit(text, limit = MAX_INPUT_BYTES) {
  const value = typeof text === 'string' ? text : '';
  if (byteLength(value) <= limit) return [value];
  const parts = [];
  let current = '';
  for (const sentence of sentencesOf(value)) {
    const candidate = current === '' ? sentence : `${current} ${sentence}`;
    if (byteLength(candidate) <= limit) {
      current = candidate;
      continue;
    }
    if (current !== '') {
      parts.push(current);
      current = '';
    }
    if (byteLength(sentence) > limit) throw refusal('google_sentence_too_long');
    current = sentence;
  }
  if (current !== '') parts.push(current);
  return parts;
}

// --- the wire --------------------------------------------------------------------------------

function statusRefusal(status) {
  if (status === 400) return refusal('bad_request');
  if (status === 401) return refusal('unauthorized');
  if (status === 403) return refusal('forbidden');
  if (status === 429) return refusal('rate_limited');
  if (status >= 500) return refusal('server_error');
  return refusal('http_failed');
}

// A body this module will not read is released, never drained.
function discard(response) {
  const body = isObject(response) ? response.body : undefined;
  if (!isObject(body) || typeof body.cancel !== 'function') return;
  try {
    const settled = body.cancel();
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* a refused answer is already decided */
  }
}

// `audioContent` decoded, or `null` when the answer carries no usable BASE64 string.
function decodeAudio(content) {
  if (typeof content !== 'string') return null;
  const text = content.trim();
  if (text === '' || text.length % 4 !== 0 || !BASE64.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.length === 0 ? null : bytes;
}

// The audio bytes of a success. The body is read as text and bounded before it is parsed, and no
// part of it is ever repeated in a sentence or an error.
async function readContent(response) {
  if (typeof response.text !== 'function') throw refusal('response_invalid');
  let body;
  try {
    body = await response.text();
  } catch {
    throw refusal('fetch_failed');
  }
  if (typeof body !== 'string') throw refusal('response_invalid');
  if (body.length > MAX_JSON_BYTES) {
    discard(response);
    throw refusal('body_too_large');
  }
  let document;
  try {
    document = JSON.parse(body);
  } catch {
    // A body that is not JSON is never echoed: the sentence above is the whole answer.
    throw refusal('response_invalid');
  }
  if (!isObject(document)) throw refusal('response_invalid');
  const bytes = decodeAudio(document.audioContent);
  if (bytes === null) throw refusal('body_invalid');
  return bytes;
}

// ONE request of ONE part, and the audio it answered. No retry, no redirect, no second host.
async function requestPart({ fetchImpl, key, checked, text }) {
  let response;
  try {
    response = await fetchImpl(SYNTHESIZE_URL, {
      method: 'POST',
      headers: { [KEY_HEADER]: key, 'Content-Type': CONTENT_TYPE },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: checked.languageCode, name: checked.name },
        audioConfig: { audioEncoding: AUDIO_ENCODING },
      }),
      redirect: 'error',
    });
  } catch {
    throw refusal('fetch_failed');
  }
  if (!isObject(response) || !Number.isInteger(response.status)) throw refusal('response_invalid');
  if (response.status < 200 || response.status > 299) {
    discard(response);
    throw statusRefusal(response.status);
  }
  return readContent(response);
}

/**
 * The audio bytes of ONE section of text: one request per part the byte limit allows, joined in
 * request order by byte concatenation.
 */
async function synthesize({ fetchImpl, key, voice, text }) {
  const checked = checkedVoice(voice);
  const parts = splitForLimit(text);
  const chunks = [];
  for (const part of parts) chunks.push(await requestPart({ fetchImpl, key, checked, text: part }));
  return Buffer.concat(chunks);
}

/**
 * What the narration records about this section: the voice and its family (through `redact.ts`, so a
 * credential repeated in the caller's own voice text never reaches a manifest, a sidecar or the
 * model), the characters it spent and the free-allowance note of that family.
 */
function provenance({ key, voice, text }) {
  const checked = checkedVoice(voice);
  const forms = redact.secretForms(key);
  return Object.freeze({
    voice: redact.redactText(voice, forms),
    family: redact.redactText(checked.family, forms),
    characters: [...text].length,
    allowance: allowanceSentence(checked.family),
  });
}

module.exports = {
  FAMILY_ALLOWANCE,
  FREE_FAMILIES,
  KEY_HEADER,
  MESSAGES,
  MAX_INPUT_BYTES,
  SYNTHESIZE_URL,
  checkedVoice,
  confirmationLines,
  provenance,
  synthesize,
};
