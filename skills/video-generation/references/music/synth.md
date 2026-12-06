# A synthesized bed, `synth`

Local, key-less and free: the bed is computed here, and it installs nothing.

- `music_synthesize` takes `cuts` (ascending seconds, at most 64), `duration` (1 to 600 s, covering
  the last cut), `mood` (`major` or `minor`), optional `tempo` (40 to 240 bpm, default 120) and
  optional `seed` (whole number 0 to 4294967295). The licence it records is "generated locally".
- One chord per span between two cuts, an accent on every cut start, and a fade-out of at most 1.5 s
  at the tail. The same cuts, duration, mood, tempo and seed are the same bytes.
- Take the cuts from the timeline you are about to render, not from the plan: each cut is a segment's
  start on the composed clock, once the junctions are counted, and `duration` is where the picture
  ends. Pass exactly that as `duration`, and pass the same number as the mix target. A cut may not sit
  at `duration` itself.
