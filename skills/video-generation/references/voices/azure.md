# Azure

A key-bearing service that takes SSML: the cues become attributes, elements and breaks around an
escaped text node.

| Cue | What this voice does |
| --- | --- |
| `rate` | prosody rate, 0.7 to 1.2 as a percentage |
| `intensity` | prosody volume, -6 to +6 dB |
| `stress_words` | `<emphasis level="strong">` around the word |
| `lead_in_seconds`, `tail_seconds` | `<break/>` in whole milliseconds, not punctuation |
| `markup_text` | read as an escaped text node, instead of `text` |

## The voice and the credential

- A voice is a neural voice name, `xx-XX-NameNeural`, for example `es-ES-ElviraNeural`. A malformed
  name is refused before any spend.
- The region and key are not part of the voice: one `<region>:<key>` credential, set once with
  `/login`, so never ask for a region.
- `markup_text` replaces the text for this voice alone and is escaped like the text, so a script
  cannot open an element of the request.
- The licence recorded with the audio is the service's terms.

## Its own refusals

- "Azure narration needs an API key; configure the tts section with /video-generation."
- "An Azure speech key is stored as <region>:<key>; store it again with /login."
