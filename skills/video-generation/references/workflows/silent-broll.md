# Silent b-roll

A bed of pictures and music, no voice. Captions optional. Twenty to sixty seconds, `21:9` or `16:9`.

## Phase order, and what differs

1. `preflight` for `video` and `music`. Nothing asks for `tts`, so do not ask the preflight for it.
2. `plan`: the shape, the length, and the mood the pictures carry.
3. `script` is skipped when nothing is spoken: no batch, no sample, no voice gate. Captions go
   straight into the `timeline`.
4. `scene_plan`, then `stock_search` and `stock_fetch`: the piece lives on the footage. With a local
   model, a `video_generate` sample per shot instead, gated (`clip-craft.md`).
5. `music_synthesize` with the timeline's cut times, or `music_search` for a licensed track.
6. `timeline`: one `music` entry in the `audio` block, and no `narration` at all. Picture length and
   bed length are the same number.
7. `render`, `probe`, then the review.

## The gates that matter

- The plan, before a single file is fetched.
- The timeline, before the render. Nothing is spoken, so this gate carries the whole cut.
- If a caption is added late, it is a change to the timeline, and the timeline gate runs again.

## Two or three ways this goes wrong

- A bed fetched but never placed: a timeline with no `audio` block renders silent.
- Every segment on `none`. One slow `motion` per still is what makes it a film, and `plan.md` holds
  the limit on a run of one kind of shot.
- The track is longer than the piece and stops mid-phrase. The bed is trimmed to the timeline and
  faded within the last seconds, so set the fade where the phrase ends.
