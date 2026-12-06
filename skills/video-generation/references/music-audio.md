# Music and audio

## Which source the section is on

The `music` section holds two exclusive options, and the tool refuses the other operation with one
sentence naming the section, the configured option and `/video-generation`:

| Configured option | The operation to call |
| --- | --- |
| `freesound` | `music_search`, then `music_fetch` |
| `synth` | `music_synthesize` |

Read the sentence, report it verbatim, and call the operation the section reports. Never call both
sources for one bed, and never call the refused one to see whether it works.

## A searched track, `freesound`

- `music_search` takes a `query`, optional `minDuration` and `maxDuration` in seconds, and an optional
  `limit` from 1 to 20. The order is by title then id, so a rerun answers the same list.
- The licence gate is applied before a candidate reaches you: only CC0 and CC-BY survive. A
  NonCommercial, NoDerivatives, ShareAlike or Sampling licence, and any licence the client does not
  recognise, is dropped. Where every result is dropped, there is no track to fetch, and that is an
  answer, not a failure to work around.
- A CC-BY candidate carries its `attribution` text; a CC0 one carries none. Record the attribution
  with the file and repeat it wherever the video is published.
- `music_fetch` takes the candidate unchanged, exactly like a stock pick, and records the licence, the
  attribution and the author beside the file.

## A synthesized bed, `synth`

- `music_synthesize` takes `cuts` (ascending seconds, at most 64), `duration` (1 to 600 s, covering
  the last cut), `mood` (`major` or `minor`), optional `tempo` (40 to 240 bpm, default 120) and
  optional `seed` (whole number 0 to 4294967295). The licence it records is "generated locally".
- One chord per span between two cuts, an accent on every cut start, and a fade-out of at most 1.5 s
  at the tail. The same cuts, duration, mood, tempo and seed are the same bytes.
- A fetched track shorter than the piece is looped, never stretched: the file is repeated and the
  result trimmed to the timeline. A bed longer than the piece is trimmed the same way.
- Take the cuts from the timeline you are about to render, not from the plan: each cut is a segment's
  start on the composed clock, once the junctions are counted, and `duration` is where the picture
  ends. A cut may not sit at `duration` itself.

## Choosing the length from the timeline

The bed must cover the composed picture, which measures `sum(segment durations) - sum(crossfade
durations)`. Pass exactly that as `duration`, and pass the same number as the mix target — the
timeline's own length is what the mix is trimmed to, to the sample.

## The mix, in the timeline's `audio` block

Optional: a timeline without it renders silent, and a block with neither narration nor music is the
same thing.

| Field | Range | Default |
| --- | --- | --- |
| `narration[].start` | seconds from 0, below the timeline length | required |
| `music.volume` | -60 to 0 dB | -18 |
| `music.fade_in`, `music.fade_out` | seconds, 0 or more, summing to no more than the length | 0 |
| `ducking.duck_db` | 0 to 40 dB | 12 |
| `ducking.attack_ms` | 1 to 2000 | 200 |
| `ducking.release_ms` | 1 to 8000 | 500 |
| `loudnorm_target` | -24 to -9 LUFS | -14 |

- Ducking is what keeps a bed under speech: the music is compressed against the narration bus alone,
  so music without narration is never ducked. -18 dB under the voice is the sound-design default;
  touch it only when the person asks for a louder or quieter bed.
- The true peak is fixed at -1.5 dBTP and is not a choice. Only the integrated target is.
- The mix is cut to the timeline length to the sample, and a track and a picture that differ by more
  than a tenth of a second are refused at the mux. Fix the timeline's numbers, never the refusal.
- A narration file longer than the space between its `start` and the next clip simply overlaps it:
  the clips are summed, not sequenced, so place the starts so they do not talk over each other.
