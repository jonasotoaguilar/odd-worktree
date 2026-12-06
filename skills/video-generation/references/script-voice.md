# Script and voice

## Write for the ear

- `script` carries `title` and `scenes`; one scene is `{id, text, delivery?}`. The `id` is what the
  shot list, the timeline and every narration entry refer to, so keep it identical everywhere.
- One scene, one idea: two sentences at most, subject first, then the verb.
- Write numbers and abbreviations as they are spoken: "four hundred", "percent". A voice reading
  "400" is one nobody follows, and jargon, acronyms and names get the same treatment: write them as
  they should sound.
- No stage direction inside `text`: how it is said is the delivery cue, how long it lasts is the
  timeline. Read it aloud; a sentence you stumble over is rewritten, not explained.

## Before the ear

- **Length comes from the sample.** Nothing relates words to seconds, so a guessed rate is a guessed
  cut: `narrate` with `sample: true` answers that scene's measured `duration`; the real rate is that
  duration over the words it read, so size the other scenes with it, cutting words rather than asking
  a voice to speed up. About 150 words a minute is a starting point, unmeasured for any provider.
- **Never invent a fact.** No statistic, date, name or quote nobody said: verify what can be
  verified with the web tools you already have before it enters a script, otherwise write it as the
  person's claim or leave it out, and say in the report what you could not verify.
- **The first sentence earns the second:** a question, a result, a surprise, under about twenty
  words, no greeting and no "in this video"; beats join with "therefore" or "but", never "and then".
- **The last five seconds carry the landing,** with no new information in them.

## The delivery cue

`delivery` is a closed set on a scene; a key outside it is refused as a malformed cue object: delete
a key, never rename it.

| Cue | Accepted value |
| --- | --- |
| `rate` | number from 0 to 1; 0.5 is as scripted |
| `intensity` | number from 0 to 1; 0.5 is as scripted |
| `stress_words` | list of non-empty words, matched whole |
| `lead_in_seconds` | seconds, zero or more |
| `tail_seconds` | seconds, zero or more |
| `markup_text` | non-empty string, read instead of `text` |

A pause a voice reads as text becomes punctuation: under 0.5 s a comma, under 1.5 s a stop, longer an
ellipsis, and a closing pause that asks for nothing is a stop. A cue the configured voice cannot
express changes nothing, and that voice's file says which ones those are.

## Which voice speaks

`voice` is a parameter of `narrate`, not a section option: `/video-generation` chooses which provider
speaks; you choose which voice does. `preflight` reports that choice for the `tts` section as
`tts: <option> · <state>`, and the same option in `details`. Read the file for that option, and never
the file of a provider this production is not using:

| Option | Read |
| --- | --- |
| `piper` | `voices/piper.md` |
| `azure` | `voices/azure.md` |
| `elevenlabs` | `voices/elevenlabs.md` |
| `google` | `voices/google.md` |

A section with no stored option is answered with the first ready one, and that one is written as the
global default, so the id reported is the id to read. A section preflight reports as unconfigured is
not ready, so you stop there and read no provider file at all.

## Sample first

- `narrate` with `sample: true` narrates ONLY the first scene and says so in `sample`; the person
  listens, then you narrate the batch without it. The sample is its own gate: a plan approval does not
  cover it, and a fresh script needs a fresh sample.
- Listen for four things: the first sentence's rhythm, a spelled-out number surviving, the pauses
  landing where the script wanted them, and whether the voice fits. Report the voice and the duration.
- With no preference, propose one voice with one reason and let the sample gate be where the person
  hears it. Never switch voice or provider to get past a refusal, and never run the batch around a
  rejected voice. One scene is one request, so a long passage becomes more scenes with their own ids:
  the two-sentence rule again.

## When the voice refuses

The `…` below is the provider's own name, so report the sentence as it arrived.

| Sentence the tool answers | What to do |
| --- | --- |
| "… narration needs an API key; configure the tts section with /video-generation." | the key is missing, not wrong |
| "… refused the API key (401); store a valid key with /login." | the key is wrong |
| "… refused the request (403); check the account and its key with /login." | the account, not the key |
| "… is rate limiting requests (429) …", "… reported a server error (5xx) …" | narrate again later |
| "The narration could not be synthesized; the provider reported a failure." | the provider ran and failed |

Report it and stop. Never switch voice, provider or engine to get past it, and never narrate the batch
to prove the sample wrong.
