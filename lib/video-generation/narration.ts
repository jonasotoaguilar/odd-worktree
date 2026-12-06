'use strict';
// T3 (S3 — video-generation): narration — `piper` locally, Azure, ElevenLabs and Google on a ready key.
//
// What this module owns: ONE call, `narrate(...)`, that turns the sections of a script into the
// audio entries a production is built from. `provider` is an INJECTED parameter chosen by the
// caller from configuration (the effective option of the `tts` section); the model-facing layer
// never exposes it, and this module only refuses a provider outside its closed list. Readiness is
// the caller's own check (`resolve.preflight`): this module refuses nothing for a provider it knows
// and does not silently downgrade a missing key to `piper`.
//
// The answer is `{provider, voice, sample, sections}` with ONE entry per narrated section:
//   { id, digest, path, kind: 'audio', source: 'tts:<provider>', voice, duration, licence }
// `digest` is the SHA-256 of the bytes in the injected asset cache, `path` is the cache file that
// cache verified, `duration` comes from the injected `probe(file)` (seconds, or `{duration}`), and
// `source` records the provider as a name — never a URL and never a key, because a credential must
// not reach a recorded source, a sidecar or an answer. NO manifest is written here: the caller
// writes `assets.json` and materializes the cache files into the workspace.
//
// `sample: true` narrates ONLY the first section it is given and says so in `sample`, which is the
// sample gate a batch must pass before the whole script is spent on a provider.
//
// Every dependency is injected, so nothing here reaches a network, spawns a binary or holds a key
// between calls: `cache` (the shared asset cache of T14: `put`, `resolve`), `run` (the package's
// `execFile`-shaped seam — fixed argv, never a shell string — with ONE added option, `input`, the
// string a binary reads on stdin), `probe`, `getKey(service)`, `fetch`, and `installRoot` (the
// piper install root of T13; the caller passes `<agentDir>/video/models`).
//
// Delivery cues are applied PER PROVIDER, because a voice performance is not one wire. The six cue
// keys are this slice's own vocabulary, one object under `delivery`:
//   rate (0..1), intensity (0..1), stress_words (a list of words), lead_in_seconds,
//   tail_seconds, markup_text
// - `piper` takes punctuation and segment splitting only. The text is split into segments at each
//   stress word (a newline between segments is the pause a text-only voice understands), the
//   closing pause becomes the heaviest punctuation mark it asks for, and the opening pause leads the
//   text with its mark. `rate` and `intensity` are not expressible in punctuation and are therefore
//   not applied — the fixed argv has no rate or volume option, and inventing one would widen it.
// - `azure` takes SSML: `prosody rate` from `rate` (the 0.7..1.2 speed range, written as a
//   relative percentage) and `prosody volume` from `intensity` (-6..+6 dB), `<break/>` tags from the
//   two pauses in milliseconds, `<emphasis level="strong">` around each stress word, and EVERY
//   text node XML-escaped, so no script text can open an element of its own.
// - `elevenlabs` takes clean punctuated text (no markup) and maps `rate` onto its 0.7..1.2
//   `voice_settings.speed`. A rate outside 0..1 is a malformed cue and is refused.
// `markup_text`, when present, is used INSTEAD of the section text for the provider that accepts
// markup (Azure) — and it is still written as an escaped text node, never as markup of its own: a
// value that arrived with the script does not become a request element here.
// A cue is refused only when the cue VALUE is malformed (a rate that is not a number in 0..1, a
// pause that is not a number of seconds, stress words that are not a list, a markup text that
// is not a string). An absent cue, and an empty `delivery`, are simply no cue. A `delivery` that
// carries a key OUTSIDE this vocabulary — an earlier name of these cues included — is a malformed
// cue object and is refused rather than silently ignored.
//
// Each provider's wire, and the credential handling of the two remote ones:
// - `piper` runs the FIXED argv `['--model', <installed voice .onnx under installRoot>, '--output_file',
//   <scratch wav>]` and hands the punctuated text on stdin. The voice must be ONE installed id
//   resolved through the piper store (`isInstalled`, T13), so a traversal, a second segment, a link
//   or a voice the store does not vouch for is refused BEFORE anything runs. The scratch directory
//   is created in the system temp directory and is removed by this module on both paths.
// - `azure` POSTs `<speak>` SSML to `https://<region>.tts.speech.microsoft.com/cognitiveservices/v1`
//   with `Ocp-Apim-Subscription-Key`, `application/ssml+xml` and `riff-24khz-16bit-mono-pcm`. The
//   stored key has the form `<region>:<key>`: the region is part of the credential, it must match
//   `[a-z0-9-]+`, and the host is pinned to that one pattern under `tts.speech.microsoft.com`, so a
//   key can never move the request to another host. Anything that is not that form is refused with
//   one fixed sentence that NAMES the form and never echoes the value.
// - `elevenlabs` POSTs `{text, model_id}` (plus `voice_settings.speed` when a rate is asked for) to
//   `https://api.elevenlabs.io/v1/text-to-speech/<voice_id>?output_format=mp3_44100_128` with
//   `xi-api-key`. The voice id is required and must be `[A-Za-z0-9]+`, so it cannot reshape the path.
// - `google` POSTs `{input, voice, audioConfig}` to the fixed
//   `https://texttospeech.googleapis.com/v1/text:synthesize` with the key in `x-goog-api-key` and
//   decodes the `audioContent` its JSON answer carries. The voice is `<language>-<family>-<variant>`
//   and only the families with a free monthly allowance are accepted; the check happens before the
//   request, in `google-tts.ts`, and a section past Google's 5,000 bytes of input is split there at
//   sentence boundaries. The provenance of that entry adds the family, the characters spent and the
//   allowance note, and the answer carries the confirmation lines of `google-tts.ts`.
// All remote calls send `redirect: 'error'`, so `fetch` refuses a redirect instead of following it.
//
// A missing key is one fixed sentence per provider naming the provider and `/video-generation`, with
// no key text. 401, 403, 429, every 5xx and every other status each answer ONE fixed sentence, and a
// body is bounded before the first byte (its declared length) and after it (its actual bytes).
//
// NOT VERIFIED, because this repository has no network and no service account: the endpoint paths,
// the header names, the `riff-24khz-16bit-mono-pcm` and `mp3_44100_128` output formats, the
// ElevenLabs `model_id`, the SSML attribute forms and the 0.7..1.2 speed range are the shape these
// services document, taken as given. Likewise, whether a given voice renders a punctuation mark as
// the pause piper is asked for cannot be settled here: the timeline (T6) is where a section's
// silence is placed exactly.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');
const { isInstalled } = require('./piper/store.ts');
const googleTts = require('./google-tts.ts');

const PIPER = 'piper';
const AZURE = 'azure';
const ELEVENLABS = 'elevenlabs';
const GOOGLE = 'google';

// The closed list of providers, in the order the `tts` section offers them.
const PROVIDERS = Object.freeze([PIPER, AZURE, ELEVENLABS, GOOGLE]);

// The one bound a child gets: ten minutes covers a long section and still ends.
const RUN_TIMEOUT_MS = 600000;
const PIPER_BIN = 'piper';
const SCRATCH_PREFIX = 'video-narration-';
const WAV_NAME = 'narration.wav';

// The largest body narration accepts: ~11 minutes of 24 kHz 16-bit mono, and far past a section.
const MAX_BODY_BYTES = 32 * 1024 * 1024;

// Azure. The region is part of the credential and is pinned under one host pattern.
const AZURE_REGION = /^[a-z0-9-]+$/;
const AZURE_HOST = 'tts.speech.microsoft.com';
const AZURE_PATH = '/cognitiveservices/v1';
const AZURE_VOICE = /^[A-Za-z0-9-]+$/;
const AZURE_OUTPUT_FORMAT = 'riff-24khz-16bit-mono-pcm';
const AZURE_CONTENT_TYPE = 'application/ssml+xml';
const AZURE_KEY_HEADER = 'Ocp-Apim-Subscription-Key';
const AZURE_LANG = 'en-US';
const SSML_NAMESPACE = 'http://www.w3.org/2001/10/synthesis';

// ElevenLabs. The voice id is part of the PATH, so it is pinned to letters and digits.
const ELEVENLABS_HOST = 'api.elevenlabs.io';
const ELEVENLABS_VOICE = /^[A-Za-z0-9]+$/;
const ELEVENLABS_OUTPUT_FORMAT = 'mp3_44100_128';
const ELEVENLABS_MODEL = 'eleven_multilingual_v2';
const ELEVENLABS_KEY_HEADER = 'xi-api-key';

// The provider speed range `rate` is mapped onto, and the rate that means "as scripted".
const SPEED_MIN = 0.7;
const SPEED_MAX = 1.2;
const RATE_NEUTRAL = 0.5;

// `intensity` is a volume, in the dB range an SSML prosody asks for, around 0 dB.
const ENERGY_MIN_DB = -6;
const ENERGY_MAX_DB = 6;

// A pause is punctuation for a text-only voice: below half a second a comma, below a second and a
// half a full stop, and anything longer the longest mark there is.
const PAUSE_SHORT_SECONDS = 0.5;
const PAUSE_LONG_SECONDS = 1.5;
const PAUSE_MARKS = Object.freeze([
  Object.freeze({ below: PAUSE_SHORT_SECONDS, mark: ',' }),
  Object.freeze({ below: PAUSE_LONG_SECONDS, mark: '.' }),
  Object.freeze({ below: Infinity, mark: '…' }),
]);

// The one mark a sentence ends with when nothing else is asked for.
const TERMINAL = /[.!?…,;:]+$/u;

// The licence recorded with each entry: the voice's own for piper, and the service's terms for the
// two that deliver audio under their own agreement.
const LICENCES = Object.freeze({
  piper: 'the installed piper voice licence',
  azure: 'Azure Speech service terms',
  elevenlabs: 'ElevenLabs terms of service',
  google: 'Google Cloud Text-to-Speech terms of service',
});

const LABELS = Object.freeze({ piper: 'piper', azure: 'Azure', elevenlabs: 'ElevenLabs', google: 'Google' });

// ONE fixed sentence per refusal. Nothing read from a caller, a response or a file is formatted in,
// and no key text is ever part of one.
const MESSAGES = Object.freeze({
  provider_unknown: 'Narration supports piper, azure, elevenlabs and google only.',
  sections_invalid: 'Narration needs a list of sections, each with an id and a text.',
  voice_missing: 'Narration needs a voice for the provider it uses.',
  voice_invalid: 'A narration voice must be one installed id: a single path segment of letters, digits, dots, dashes and underscores.',
  azure_voice_invalid: 'An Azure voice must be one voice name of letters, digits and dashes.',
  elevenlabs_voice_invalid: 'An ElevenLabs voice must be one voice id of letters and digits.',
  delivery_invalid: 'A section delivery must be an object of delivery cues.',
  rate_invalid: 'A delivery rate must be a number from 0 to 1.',
  intensity_invalid: 'A delivery intensity must be a number from 0 to 1.',
  pause_invalid: 'A delivery pause must be a number of seconds that is zero or greater.',
  stress_words_invalid: 'Delivery stress words must be a list of words.',
  markup_text_invalid: 'A delivery markup text must be a non-empty string.',
  cache_invalid: 'Narration needs the asset cache to store what it records.',
  probe_invalid: 'Narration needs a probe that reads a duration.',
  runner_invalid: 'Narration needs a runner to call the synthesizer.',
  fetch_invalid: 'The provider needs a fetch to reach its service.',
  get_key_invalid: 'Narration needs a key resolver for the provider it uses.',
  piper_missing: 'That piper voice is not installed; install it with /video-generation.',
  piper_model_missing: 'That installed piper voice records no model file, so it cannot narrate.',
  piper_scratch_failed: 'The piper scratch directory could not be prepared, so nothing was narrated.',
  run_failed: 'The narration could not be synthesized; the provider reported a failure.',
  azure_key_missing: 'Azure narration needs an API key; configure the tts section with /video-generation.',
  elevenlabs_key_missing: 'ElevenLabs narration needs an API key; configure the tts section with /video-generation.',
  google_key_missing: 'Google narration needs an API key; configure the tts section with /video-generation.',
  azure_key_invalid: 'An Azure speech key is stored as <region>:<key>; store it again with /login.',
  probe_failed: 'The narrated audio duration could not be read.',
});

// The sentences one remote provider answers with, each carrying that provider's own name.
const PROVIDER_MESSAGES = Object.freeze({
  fetch_failed: (label) => `${label} narration could not reach its service.`,
  unauthorized: (label) => `${label} refused the API key (401); store a valid key with /login.`,
  forbidden: (label) => `${label} refused the request (403); check the account and its key with /login.`,
  rate_limited: (label) => `${label} is rate limiting requests (429); narrate again later.`,
  server_error: (label) => `${label} reported a server error (5xx); narrate again later.`,
  http_failed: (label) => `${label} answered a status narration does not accept.`,
  body_too_large: (label) => `${label} answered more bytes than narration accepts, so nothing was kept.`,
  body_invalid: (label) => `${label} answered no audio bytes, so nothing was kept.`,
  response_invalid: (label) => `${label} answered something narration does not read as audio.`,
});

function refuse(code) {
  return new WorkspaceError(code, MESSAGES[code]);
}

function providerRefusal(code, label) {
  return new WorkspaceError(code, PROVIDER_MESSAGES[code](label));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// The three values that can be asked for, checked once each: an injected function, the cache, and
// the one-segment voice id piper installs under.
function checkedFunction(value, code) {
  if (typeof value !== 'function') throw refuse(code);
  return value;
}

function checkedCache(cache) {
  if (!isObject(cache) || typeof cache.put !== 'function' || typeof cache.resolve !== 'function') {
    throw refuse('cache_invalid');
  }
  return cache;
}

function isSafeSegment(value) {
  return typeof value === 'string'
    && /^[A-Za-z0-9._-]+$/.test(value)
    && value !== '.'
    && value !== '..';
}

// The voice of one provider, checked before any work: a missing voice is one sentence, a value that
// cannot name a voice of that provider is another. Nothing here reads a file or a network.
function checkedVoice(provider, voice) {
  if (voice === undefined || voice === null) throw refuse('voice_missing');
  if (provider === PIPER) {
    if (!isSafeSegment(voice)) throw refuse('voice_invalid');
    return voice;
  }
  if (provider === AZURE) {
    if (typeof voice !== 'string' || !AZURE_VOICE.test(voice)) throw refuse('azure_voice_invalid');
    return voice;
  }
  if (provider === GOOGLE) {
    // The shape and the family's free allowance, in the module that owns the wire: both are
    // refused here, before a key is resolved or anything is spent.
    googleTts.checkedVoice(voice);
    return voice;
  }
  if (typeof voice !== 'string' || !ELEVENLABS_VOICE.test(voice)) throw refuse('elevenlabs_voice_invalid');
  return voice;
}

// --- the script's sections -------------------------------------------------------------------

const NO_CUES = Object.freeze({
  rate: null,
  intensity: null,
  leadIn: 0,
  tail: 0,
  stressWords: Object.freeze([]),
  markupText: null,
});

// One cue that must be a share of its range when it is there at all. `null` means "not asked for".
function fractionOf(value, code) {
  if (value === undefined || value === null) return null;
  if (!isFiniteNumber(value) || value < 0 || value > 1) throw refuse(code);
  return value;
}

function pauseOf(value) {
  if (value === undefined || value === null) return 0;
  if (!isFiniteNumber(value) || value < 0) throw refuse('pause_invalid');
  return value;
}

function stressOf(value) {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value)) throw refuse('stress_words_invalid');
  const words = [];
  for (const word of value) {
    if (!isNonblankString(word)) throw refuse('stress_words_invalid');
    words.push(word.trim());
  }
  return Object.freeze(words);
}

function textOf(value) {
  if (value === undefined || value === null) return null;
  if (!isNonblankString(value)) throw refuse('markup_text_invalid');
  return value;
}

// The closed cue vocabulary of one `delivery` object. A key outside it — an earlier name of one of
// these cues included — is a malformed cue object, so it is refused instead of ignored.
const CUE_KEYS = Object.freeze([
  'rate',
  'intensity',
  'stress_words',
  'lead_in_seconds',
  'tail_seconds',
  'markup_text',
]);

// One section's delivery, with every default applied. An absent or empty `delivery` is no cue; a
// cue value of the wrong shape, and a key outside the vocabulary, are a malformed cue object.
function readDelivery(delivery) {
  if (delivery === undefined || delivery === null) return NO_CUES;
  if (!isObject(delivery)) throw refuse('delivery_invalid');
  for (const key of Object.keys(delivery)) {
    if (!CUE_KEYS.includes(key)) throw refuse('delivery_invalid');
  }
  return Object.freeze({
    rate: fractionOf(delivery.rate, 'rate_invalid'),
    intensity: fractionOf(delivery.intensity, 'intensity_invalid'),
    leadIn: pauseOf(delivery.lead_in_seconds),
    tail: pauseOf(delivery.tail_seconds),
    stressWords: stressOf(delivery.stress_words),
    markupText: textOf(delivery.markup_text),
  });
}

// The sections of one script: an id a caller records and a text a voice speaks. An empty list is
// refused too, because a batch with no section is not a batch and a sample has no first section.
function readSections(sections) {
  if (!Array.isArray(sections) || sections.length === 0) throw refuse('sections_invalid');
  return sections.map((section) => {
    if (!isObject(section) || !isNonblankString(section.id) || !isNonblankString(section.text)) {
      throw refuse('sections_invalid');
    }
    return { id: section.id.trim(), text: section.text.trim(), cues: readDelivery(section.delivery) };
  });
}

// --- the cues, per provider ------------------------------------------------------------------

// The words of a text or of an SSML body, in order: whitespace collapses and nothing is invented.
function wordsOf(text) {
  return text.split(/\s+/u).filter((word) => word !== '');
}

// A token split into the punctuation around it and the word itself, so an emphasis element never
// swallows a full stop and a quoted word keeps its quotation marks outside the element.
function edgeSplit(token) {
  const characters = [...token];
  const isWord = (character) => /[\p{L}\p{N}]/u.test(character);
  let start = 0;
  while (start < characters.length && !isWord(characters[start])) start += 1;
  let end = characters.length;
  while (end > start && !isWord(characters[end - 1])) end -= 1;
  return {
    lead: characters.slice(0, start).join(''),
    core: characters.slice(start, end).join(''),
    tail: characters.slice(end).join(''),
  };
}

function stressSet(cues) {
  return new Set(cues.stressWords.map((word) => word.toLowerCase()));
}

function isStressed(token, set) {
  const { core } = edgeSplit(token);
  return core !== '' && set.has(core.toLowerCase());
}

// A pause as the punctuation a text-only voice understands: nothing for no pause, then a comma, a
// full stop and the longest mark there is.
function pauseMark(seconds) {
  if (!(seconds > 0)) return '';
  const row = PAUSE_MARKS.find((entry) => seconds < entry.below);
  return row === undefined ? '' : row.mark;
}

// The text piper and ElevenLabs are given: normalized, split into segments at each stress word,
// closed with the mark the closing pause asks for (a full stop when it asks for nothing) and led by
// the mark the opening pause asks for. Pure, so the same section always answers the same string.
function punctuatedText(section) {
  const set = stressSet(section.cues);
  const segments = [];
  let current = [];
  for (const token of wordsOf(section.text)) {
    const emphasised = isStressed(token, set);
    if (emphasised && current.length > 0) {
      segments.push(current);
      current = [];
    }
    current.push(token);
    if (emphasised) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);

  let body = segments.map((segment) => segment.join(' ')).join('\n');
  const after = pauseMark(section.cues.tail);
  if (after === '') body = TERMINAL.test(body) ? body : `${body}.`;
  else body = `${body.replace(TERMINAL, '')}${after}`;
  const before = pauseMark(section.cues.leadIn);
  return before === '' ? body : `${before} ${body}`;
}

// The speed `rate` maps onto: the provider range 0.7..1.2, neutral at the middle rate so half way is
// exactly 1.0, and rounded to two decimals so every provider writes the same number.
function speedForRate(rate) {
  if (!isFiniteNumber(rate) || rate < 0 || rate > 1) throw refuse('rate_invalid');
  const speed = rate <= RATE_NEUTRAL
    ? SPEED_MIN + (rate / RATE_NEUTRAL) * (1 - SPEED_MIN)
    : 1 + ((rate - RATE_NEUTRAL) / (1 - RATE_NEUTRAL)) * (SPEED_MAX - 1);
  return Math.round(speed * 100) / 100;
}

function signedPercent(value) {
  return value > 0 ? `+${value}%` : `${value}%`;
}

function signedDecibels(value) {
  return value > 0 ? `+${value}dB` : `${value}dB`;
}

// Prosody is asked for only when a rate or an intensity was asked for: a section with no cue gets
// the plain text, and no attribute this module invented.
function prosodyAttributes(cues) {
  const attributes = [];
  if (cues.rate !== null) attributes.push(`rate="${signedPercent(Math.round((speedForRate(cues.rate) - 1) * 100))}"`);
  if (cues.intensity !== null) {
    const decibels = Math.round(ENERGY_MIN_DB + cues.intensity * (ENERGY_MAX_DB - ENERGY_MIN_DB));
    attributes.push(`volume="${signedDecibels(decibels)}"`);
  }
  return attributes;
}

// A pause as an SSML break, in whole milliseconds: a pause that rounds to nothing is no break.
function breakTag(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  return milliseconds > 0 ? `<break time="${milliseconds}ms"/>` : '';
}

// Every text node escaped, both quote characters included, so nothing a script holds can open an
// element or end an attribute of this module's own SSML.
function escapeXml(text) {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

// One token as an escaped text node, with the emphasis element around its word and the punctuation
// around it left outside.
function azureToken(token, set) {
  const { lead, core, tail } = edgeSplit(token);
  if (core === '' || !set.has(core.toLowerCase())) return escapeXml(token);
  return `${escapeXml(lead)}<emphasis level="strong">${escapeXml(core)}</emphasis>${escapeXml(tail)}`;
}

// The whole SSML body of one section. The text is the `markup_text` when the script asks for one,
// and it is a text node either way.
function azureSsml(voice, section) {
  const cues = section.cues;
  const set = stressSet(cues);
  const source = cues.markupText === null ? section.text : cues.markupText;
  const body = wordsOf(source).map((token) => azureToken(token, set)).join(' ');
  const attributes = prosodyAttributes(cues);
  const inner = attributes.length === 0 ? body : `<prosody ${attributes.join(' ')}>${body}</prosody>`;
  return `<speak version="1.0" xmlns="${SSML_NAMESPACE}" xml:lang="${AZURE_LANG}">`
    + `<voice name="${escapeXml(voice)}">${breakTag(cues.leadIn)}${inner}${breakTag(cues.tail)}</voice>`
    + '</speak>';
}

// --- the wires -------------------------------------------------------------------------------

function azureUrl(region) {
  return `https://${region}.${AZURE_HOST}${AZURE_PATH}`;
}

function elevenlabsUrl(voice) {
  return `https://${ELEVENLABS_HOST}/v1/text-to-speech/${voice}?output_format=${ELEVENLABS_OUTPUT_FORMAT}`;
}

// The Azure credential, which is a region AND a key. Anything that is not `<region>:<key>` with a
// region of lowercase letters, digits and dashes and a non-empty key is refused with the one
// sentence that names the form; the value it carried is never repeated.
function azureCredential(raw) {
  const separator = raw.indexOf(':');
  if (separator <= 0) throw refuse('azure_key_invalid');
  const region = raw.slice(0, separator);
  const key = raw.slice(separator + 1).trim();
  if (!AZURE_REGION.test(region) || key === '') throw refuse('azure_key_invalid');
  return { region, key };
}

// The one key resolution of a batch: the injected resolver is asked ONCE for this provider, and a
// missing or unreadable answer is that provider's own missing-key sentence.
async function resolveKey(getKey, provider) {
  let answer;
  try {
    answer = await getKey(provider);
  } catch {
    answer = null;
  }
  if (!isNonblankString(answer)) {
    if (provider === AZURE) throw refuse('azure_key_missing');
    if (provider === GOOGLE) throw refuse('google_key_missing');
    throw refuse('elevenlabs_key_missing');
  }
  return answer.trim();
}

// A status that is not a success, mapped to the one sentence its class answers. A body this module
// will not read is released, never drained.
function statusRefusal(status, label) {
  if (status === 401) return providerRefusal('unauthorized', label);
  if (status === 403) return providerRefusal('forbidden', label);
  if (status === 429) return providerRefusal('rate_limited', label);
  if (status >= 500) return providerRefusal('server_error', label);
  return providerRefusal('http_failed', label);
}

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

function declaredLength(response) {
  const headers = isObject(response) ? response.headers : undefined;
  if (!isObject(headers) || typeof headers.get !== 'function') return null;
  let raw = null;
  try {
    raw = headers.get('content-length');
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) ? value : null;
}

// The bytes of one answer, bounded by what it declares before the first read and by what it
// actually delivered afterwards.
async function readAudio(response, label) {
  const declared = declaredLength(response);
  if (declared !== null && declared > MAX_BODY_BYTES) {
    discard(response);
    throw providerRefusal('body_too_large', label);
  }
  if (typeof response.arrayBuffer !== 'function') throw providerRefusal('response_invalid', label);
  let raw;
  try {
    raw = await response.arrayBuffer();
  } catch {
    throw providerRefusal('fetch_failed', label);
  }
  let bytes;
  if (raw instanceof ArrayBuffer) bytes = Buffer.from(new Uint8Array(raw));
  else if (ArrayBuffer.isView(raw)) bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  else throw providerRefusal('response_invalid', label);
  if (bytes.length > MAX_BODY_BYTES) throw providerRefusal('body_too_large', label);
  if (bytes.length === 0) throw providerRefusal('body_invalid', label);
  return bytes;
}

// One request, and the bytes of a success. A redirect is refused by `fetch` itself
// (`redirect: 'error'`), so this module never follows one.
async function requestAudio(fetchImpl, label, url, init) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    throw providerRefusal('fetch_failed', label);
  }
  if (!isObject(response) || !Number.isInteger(response.status)) {
    throw providerRefusal('response_invalid', label);
  }
  if (response.status < 200 || response.status > 299) {
    discard(response);
    throw statusRefusal(response.status, label);
  }
  return readAudio(response, label);
}

// --- the three providers ---------------------------------------------------------------------

// The installed voice a piper run needs: resolved through the piper store, so a voice the store does
// not vouch for is never narrated with, and the voice's own licence is recorded with the entry.
function piperPlan(installRoot, voice) {
  const installed = isInstalled(installRoot, { voice });
  if (installed === null) throw refuse('piper_missing');
  const model = installed.files.find((file) => file.name.toLowerCase().endsWith('.onnx'));
  if (model === undefined) throw refuse('piper_model_missing');
  return {
    model: model.path,
    licence: isNonblankString(installed.licence) ? installed.licence : LICENCES.piper,
  };
}

// A scratch directory of this module's own, outside the worktree, removed on both paths.
async function withScratch(work) {
  let directory;
  try {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), SCRATCH_PREFIX));
  } catch {
    throw refuse('piper_scratch_failed');
  }
  try {
    return await work(directory);
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {
      /* a scratch directory the OS keeps is the OS's own to clean */
    }
  }
}

// The one child call: the fixed argv, the bound, the text on stdin, and never a retry.
async function runOnce(run, argv, input) {
  let outcome;
  try {
    outcome = await run(PIPER_BIN, argv, { timeoutMs: RUN_TIMEOUT_MS, input });
  } catch {
    throw refuse('run_failed');
  }
  const error = isObject(outcome) ? outcome.error : undefined;
  if (!isObject(outcome) || outcome.status !== 0 || (error !== null && error !== undefined)) {
    throw refuse('run_failed');
  }
  return outcome;
}

async function piperAudio({ run, cache, plan, section }) {
  return withScratch(async (directory) => {
    const wav = path.join(directory, WAV_NAME);
    await runOnce(run, ['--model', plan.model, '--output_file', wav], punctuatedText(section));
    let stats = null;
    try {
      stats = fs.statSync(wav);
    } catch {
      stats = null;
    }
    // A run that reported success but left no audio is the same failure as one that reported none.
    if (stats === null || !stats.isFile() || stats.size === 0) throw refuse('run_failed');
    return cache.put({ file: wav, source: `tts:${PIPER}`, licence: plan.licence });
  });
}

async function azureAudio({ fetchImpl, cache, credential, voice, section }) {
  const bytes = await requestAudio(fetchImpl, LABELS[AZURE], azureUrl(credential.region), {
    method: 'POST',
    headers: {
      [AZURE_KEY_HEADER]: credential.key,
      'Content-Type': AZURE_CONTENT_TYPE,
      'X-Microsoft-OutputFormat': AZURE_OUTPUT_FORMAT,
    },
    body: azureSsml(voice, section),
    redirect: 'error',
  });
  return cache.put({ bytes, source: `tts:${AZURE}`, licence: LICENCES.azure });
}

async function elevenlabsAudio({ fetchImpl, cache, key, voice, section }) {
  const payload: { text: string; model_id: string; voice_settings?: any } = { text: punctuatedText(section), model_id: ELEVENLABS_MODEL };
  // The rate is this provider's own speed setting, and nothing is sent when no rate is asked for.
  if (section.cues.rate !== null) payload.voice_settings = { speed: speedForRate(section.cues.rate) };
  const bytes = await requestAudio(fetchImpl, LABELS[ELEVENLABS], elevenlabsUrl(voice), {
    method: 'POST',
    headers: {
      [ELEVENLABS_KEY_HEADER]: key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    redirect: 'error',
  });
  return cache.put({ bytes, source: `tts:${ELEVENLABS}`, licence: LICENCES.elevenlabs });
}

// One Google section: the module that owns that wire checks the voice family, splits the text at
// Google's byte bound, and joins the parts into the ONE audio entry this contract states.
async function googleAudio({ fetchImpl, cache, key, voice, section }) {
  const bytes = await googleTts.synthesize({ fetchImpl, key, voice, text: punctuatedText(section) });
  return cache.put({ bytes, source: `tts:${GOOGLE}`, licence: LICENCES.google });
}

// --- the one entry point ---------------------------------------------------------------------

// A duration through the injected probe: seconds, or an object that carries them. A probe that
// throws and an answer that is not a number are the same refusal.
async function readDuration(probe, file) {
  let answer;
  try {
    answer = await probe(file);
  } catch {
    throw refuse('probe_failed');
  }
  const value = isObject(answer) ? answer.duration : answer;
  if (!isFiniteNumber(value)) throw refuse('probe_failed');
  return value;
}

// ONE entry per narrated section, each naming the cache file its digest verified. `describe` is the
// provider's own provenance for a section (the family, the characters spent and the allowance note
// of Google); a provider without one records exactly the fields above.
async function collect({ provider, voice, sections, sample, cache, probe, licence, synthesize, describe = null }) {
  const entries = [];
  for (const section of sections) {
    const digest = await synthesize(section);
    const file = cache.resolve(digest);
    const duration = await readDuration(probe, file);
    const entry = {
      id: section.id,
      digest,
      path: file,
      kind: 'audio',
      source: `tts:${provider}`,
      voice,
      duration,
      licence,
    };
    if (describe !== null) Object.assign(entry, describe(section));
    entries.push(entry);
  }
  return { provider, voice, sample, sections: entries };
}

/**
 * Narrate the sections of one script with the provider the caller chose.
 *
 * `sample: true` narrates only the first section it is given, and the answer says so.
 */
type NarrateSeam = {
  provider?: any;
  sections?: any;
  voice?: any;
  cache?: any;
  probe?: (...args: any[]) => any;
  sample?: any;
  run?: (...args: any[]) => any;
  installRoot?: any;
  fetch?: (...args: any[]) => any;
  getKey?: (...args: any[]) => any;
};

async function narrate(options: NarrateSeam = {}) {
  const input: NarrateSeam = isObject(options) ? options : {};
  const provider = input.provider;
  if (!PROVIDERS.includes(provider)) throw refuse('provider_unknown');

  const sections = readSections(input.sections);
  const voice = checkedVoice(provider, input.voice);
  const cache = checkedCache(input.cache);
  const probe = checkedFunction(input.probe, 'probe_invalid');
  const sample = input.sample === true;
  const batch = sample ? sections.slice(0, 1) : sections;

  if (provider === PIPER) {
    const run = checkedFunction(input.run, 'runner_invalid');
    const plan = piperPlan(input.installRoot, voice);
    return collect({
      provider,
      voice,
      sections: batch,
      sample,
      cache,
      probe,
      licence: plan.licence,
      synthesize: (section) => piperAudio({ run, cache, plan, section }),
    });
  }

  const fetchImpl = checkedFunction(input.fetch, 'fetch_invalid');
  const getKey = checkedFunction(input.getKey, 'get_key_invalid');
  const key = await resolveKey(getKey, provider);

  if (provider === AZURE) {
    const credential = azureCredential(key);
    return collect({
      provider,
      voice,
      sections: batch,
      sample,
      cache,
      probe,
      licence: LICENCES.azure,
      synthesize: (section) => azureAudio({ fetchImpl, cache, credential, voice, section }),
    });
  }

  if (provider === GOOGLE) {
    const provenanceOf = (section) => googleTts.provenance({ key, voice, text: punctuatedText(section) });
    const described = batch.map((section) => provenanceOf(section));
    const answer = await collect({
      provider,
      voice: described[0].voice,
      sections: batch,
      sample,
      cache,
      probe,
      licence: LICENCES.google,
      synthesize: (section) => googleAudio({ fetchImpl, cache, key, voice, section }),
      describe: provenanceOf,
    });
    return {
      ...answer,
      confirmation: googleTts.confirmationLines({
        key,
        voice: described[0].voice,
        family: described[0].family,
        characters: described.reduce((total, entry) => total + entry.characters, 0),
      }),
    };
  }

  return collect({
    provider,
    voice,
    sections: batch,
    sample,
    cache,
    probe,
    licence: LICENCES.elevenlabs,
    synthesize: (section) => elevenlabsAudio({ fetchImpl, cache, key, voice, section }),
  });
}

module.exports = {
  MESSAGES,
  PROVIDER_MESSAGES,
  PROVIDERS,
  narrate,
  speedForRate,
};
