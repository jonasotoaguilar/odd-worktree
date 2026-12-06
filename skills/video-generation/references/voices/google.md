# Google

Cloud Text-to-Speech: plain punctuated text plus a voice name, and a free monthly allowance that is
its own per voice family.

| Cue | What this voice does |
| --- | --- |
| `rate` | not applied |
| `intensity` | not applied |
| `stress_words` | a new spoken segment each |
| `lead_in_seconds`, `tail_seconds` | punctuation, as the common file states |
| `markup_text` | ignored |

## The voice and the allowance

- A voice is `<language>-<family>-<variant>`, for example `en-US-Neural2-C`; a name without that shape
  is refused before any spend.
- The free monthly allowance is per family: four million characters each for Standard and WaveNet, and
  one million each for Neural2, Studio, Polyglot and Chirp3-HD.
- Gemini TTS and the instant custom voice have NO free monthly allowance, and the refusal names the
  family: choose a free one instead of retrying.
- Split at sentence boundaries: one request carries at most 5,000 bytes of input, so a longer
  section is split there, and one sentence past the bound is refused whole rather than cut.
- The licence recorded with the audio is the service's terms of service.

## Its own refusals

- "Google narration needs an API key; configure the tts section with /video-generation."
- "Google refused the request (400); check the voice and the text with /video-generation."
- A family with no allowance answers "The `<family>` voice family of Google has no free monthly
  allowance, so nothing was narrated; choose Standard, WaveNet, Neural2, Studio, Polyglot or
  Chirp3-HD." That family costs; choose a free one.
- A section with a sentence past the 5,000 bytes a request accepts answers "One sentence of this
  section is longer than the 5,000 bytes a Google request accepts, so nothing was narrated; split it
  into shorter sentences." Split it; never cut.
