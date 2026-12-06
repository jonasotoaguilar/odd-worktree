# Script and voice

## Write for the ear

- `script` carries `title` and `scenes`; one scene is `{id, text, delivery?}`. The `id` is what the
  shot list, the timeline and every recorded narration entry refer to, so keep it identical
  everywhere.
- One scene, one idea: two spoken sentences at most. Put the subject first, then the verb.
- Write numbers, symbols and abbreviations as they are spoken: "four hundred", "percent", "for
  example". A voice reading "400" is a voice the person cannot follow.
- No stage direction inside `text`. How it is said belongs to the delivery cue, how long it is lasts
  belongs to the timeline.
- Read the section aloud. A sentence you stumble over is rewritten, never explained.

## The delivery cue

`delivery` is a closed set on a scene. A key outside it is refused as a malformed cue object, so
delete a key instead of renaming it.

| Cue | Accepted value |
| --- | --- |
| `rate` | number from 0 to 1; 0.5 is as scripted |
| `intensity` | number from 0 to 1; 0.5 is as scripted |
| `stress_words` | list of non-empty words, matched as whole words |
| `lead_in_seconds` | number of seconds, zero or more |
| `tail_seconds` | number of seconds, zero or more |
| `markup_text` | non-empty string, read instead of `text` |

## Which voice speaks

`voice` is a parameter of `narrate`, not a section option: `/video-generation` chooses which
provider speaks, and you choose which voice of that provider does.

| Provider | What `voice` is | Example |
| --- | --- | --- |
| piper, local | one voice id that is already installed | `es_AR-daniela-high` |
| Azure | a neural voice name, `xx-XX-NameNeural` | `es-ES-ElviraNeural` |
| ElevenLabs | an opaque id of letters and digits | one from the person's own library |

- Our local catalog pins exactly three voices: `es_AR-daniela-high` (Spanish, Argentina, high
  quality), `en_US-lessac-medium` and `en_US-amy-medium`. A piece that needs another language is a
  gap to report to the person, never a voice id to invent; a voice that is not installed is refused
  before anything is spent.
- The Azure region and key are not part of the voice: they are one `<region>:<key>` credential, set
  once with `/login`, so never ask the person for a region here. Ask which voice they want, or
  propose one with a one-line reason, language match first; a malformed name is refused before any
  spend.
- The ElevenLabs id comes from the person's own library, so ask for it. Never invent one, and never
  assume a display name is a valid id.
- With no preference, propose one voice with one reason and let the sample gate be where the person
  hears it. Never switch voice or provider to get past a refusal, and never run the batch to work
  around a rejected voice. One scene is one request, so a long passage becomes more scenes with
  their own ids rather than one huge text: that is the two-sentence rule again, and it is what keeps
  every request small.

## How each voice applies it

| Cue | piper, the local voice | Azure | ElevenLabs |
| --- | --- | --- | --- |
| `rate` | not applied | prosody rate, 0.7 to 1.2 as a percentage | `voice_settings.speed`, 0.7 to 1.2 |
| `intensity` | not applied | prosody volume, -6 to +6 dB | not applied |
| `stress_words` | each one starts a new spoken segment | `<emphasis level="strong">` around the word | punctuation only |
| the two pauses | punctuation | `<break/>` in whole milliseconds | punctuation |
| `markup_text` | ignored | read as an escaped text node | ignored |

- A pause becomes punctuation for two of the three voices: under 0.5 s a comma, under 1.5 s a full
  stop, longer an ellipsis. The closing pause defaults to a full stop when nothing asks for one.
- `markup_text` replaces the text for Azure alone, and even there it is escaped like the text: a
  script cannot open an element of the request.
- The voice is checked before anything is spent: piper wants ONE installed voice id, Azure a voice
  name of letters, digits and dashes, ElevenLabs a voice id of letters and digits.
- `rate` and `intensity` are not placeholders for the local voice: nothing is applied, and asking for
  them there changes nothing.

## Sample first

- `narrate` with `sample: true` narrates ONLY the first scene it is given and says so in `sample`.
- Narrate that one scene, have the person listen, then narrate the batch without `sample`.
- Listen for four things: whether the first sentence opens at a usable rhythm, whether a spelled-out
  number survives, whether the pause marks landed where the script wanted them, and whether this
  voice fits the piece. Report the voice and the duration you got.
- The sample is its own gate. A plan approval does not cover it, and a sample approval does not
  approve a re-written script.

## When the voice refuses

| Sentence the tool answers | What to do |
| --- | --- |
| "That piper voice is not installed; install it with /video-generation." | install that voice, or stop |
| "Azure narration needs an API key; configure the tts section with /video-generation." | the key is missing, not wrong |
| "ElevenLabs narration needs an API key; configure the tts section with /video-generation." | the same |
| "… refused the API key (401); store a valid key with /login." | the key is wrong |
| "… refused the request (403); check the account and its key with /login." | the account, not the key |
| "… is rate limiting requests (429) …", "… reported a server error (5xx) …" | narrate again later |
| "The narration could not be synthesized; the provider reported a failure." | the provider ran and failed |

Report the sentence as it arrived and stop. Never switch voice, provider or engine to get past it, and
never narrate the batch to prove the sample wrong.
