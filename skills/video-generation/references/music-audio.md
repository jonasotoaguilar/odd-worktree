# Music and audio

## Which source the section is on

The `music` section holds two exclusive options, and the tool refuses the other operation with one
sentence naming the section, the configured option and `/video-generation`. Read the sentence, report
it verbatim, and call the operation the section reports. `preflight` reports that choice as
`music: <option> · <state>`, and the same option in `details`. Read the file for that option, and
never the file of a source this production is not using:

| Option | Read |
| --- | --- |
| `freesound` | `music/freesound.md` |
| `synth` | `music/synth.md` |

A section with no stored option is answered with the first ready one, and that one is written as the
global default, so the id reported is the id to read. A section preflight reports as unconfigured is
not ready, so you stop there. Never call both sources for one bed, and never call the refused one to
see whether it works.

## Choosing the length from the timeline

The bed must cover the composed picture: `sum(segment durations) - sum(crossfade durations)`. The
timeline's own length is what the mix is trimmed to, to the sample.

A bed shorter than the piece is looped, never stretched: the file is repeated and the result trimmed
to the timeline. One longer than the piece is trimmed the same way.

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
