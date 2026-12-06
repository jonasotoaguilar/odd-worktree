# Social short

A vertical piece for a feed: 1080x1920, `9:16`, capped at 180 s. Fifteen to forty-five seconds is
usual.

## Phase order, and what differs

1. `preflight` for `video`, `music`, and `tts` only when there is a voice.
2. `plan`: platform `9:16`, and a scene count that gives each line its own cut.
3. `script`: short lines, four to eight words each, one per scene.
4. `narrate` with `sample: true` when there is narration; gate; then the batch.
5. `scene_plan`, then `stock_search` for portrait footage, and `stock_fetch`; with a local model,
   one `video_generate` sample per line, gated (`clip-craft.md`).
6. `music_synthesize`: a fast tempo, the timeline's cut times as `cuts`, and the composed length as
   `duration`. A searched track works too, if its licence can be satisfied.
7. `timeline`: one segment per line, a caption on each, and a cut rather than a fade.
8. `render`, `probe`, then the review.

## The gates that matter

- The plan: the length chosen here is the length of the whole cut.
- The narration sample, when there is a voice: a voice too slow for a feed is a re-script.
- The timeline, before the render. Nothing else re-checks the length.

## Two or three ways this goes wrong

- A caption written for a paragraph: on a two-second cut it is unreadable, so shorten the line or
  split the scene.
- Crossfades on every junction: each shortens the cut, so a short piece ends early. Keep the cuts and
  reserve a fade for the ending.
- The music misses the cuts because they moved after it was made: re-synthesize from the timeline's own
  times, not the plan's.
