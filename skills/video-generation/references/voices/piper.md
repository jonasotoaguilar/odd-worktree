# piper, the local voice

Local and offline: one child process reads the text and writes one audio file, with no key.

| Cue | What this voice does |
| --- | --- |
| `rate` | not applied: the fixed command carries no speed |
| `intensity` | not applied |
| `stress_words` | a new spoken segment each |
| `lead_in_seconds`, `tail_seconds` | punctuation, as the common file states |
| `markup_text` | ignored |

## The voices

`voice` is one installed voice id: a single segment of letters, digits, dots, dashes and underscores,
resolved against the installed voices before anything runs. Our catalog pins three:
`es_AR-daniela-high` (Spanish, Argentina, high), `en_US-lessac-medium` and `en_US-amy-medium`. Another
language is a gap to report, never an id to invent.

## Limits and refusals

- The licence recorded with the audio is the installed voice's own licence.
- Nothing is spent before the voice is found. An uninstalled one answers, verbatim:
  "That piper voice is not installed; install it with /video-generation." Install that voice, or stop.
- An installed voice whose directory records no model file answers "That installed piper voice records
  no model file, so it cannot narrate."
