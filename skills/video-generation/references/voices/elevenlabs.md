# ElevenLabs

A key-bearing service that takes plain punctuated text and one speed setting.

| Cue | What this voice does |
| --- | --- |
| `rate` | `voice_settings.speed`, 0.7 to 1.2 |
| `intensity` | not applied |
| `stress_words` | punctuation only |
| `lead_in_seconds`, `tail_seconds` | punctuation, as the common file states |
| `markup_text` | ignored |

## The voice

- The `voice` is an opaque id of letters and digits that comes from the person's own library, so ask
  for it. Never invent one, and never assume a display name is a valid id; a malformed id is refused
  before any spend.
- The text it receives is punctuated and carries no markup: a pause is a mark, and nothing in the
  script becomes an element of the request.
- The service's model is pinned by this package, so there is no model or language to choose. The key
  is set once with `/login`; never ask the person for it in chat.
- The licence recorded with the audio is the service's terms of service.

## Its own refusal

- "ElevenLabs narration needs an API key; configure the tts section with /video-generation."
