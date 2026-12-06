# Explainer

Stock footage under a narration, with a music bed. The full run of this skill.

## Phase order, and what differs

1. `preflight` for `video`, `tts` and `music`.
2. `plan`: `16:9`, one idea per scene, six to ten scenes; a minute to two and a half minutes is
   usual.
3. `script`: one scene per idea, two spoken sentences each.
4. `narrate` with `sample: true`; gate; then the batch.
5. `scene_plan`, then `stock_search` for landscape footage, one pick per scene, and `stock_fetch`;
   with a local model, one `video_generate` sample per scene instead, gated (`clip-craft.md`).
6. `music_search`, or `music_synthesize` with the timeline's own cut times.
7. `timeline`: one segment per narration scene, with the narration clip's `start` at the segment's
   own start and the bed at its own volume.
8. `render`, `probe`, then the review.

## The gates that matter

- Plan approval, before a single word of script.
- The narration sample, before the batch is spent.
- The timeline, before the render. A plan approval covers neither of the other two.

## Two or three ways this goes wrong

- A narration clip outlasts its scene. The next clip is summed over it, so the two voices talk
  together: fix the script or the scene's duration, never the volume.
- A stock clip is shorter than its segment plus the in-point: the render refuses it as starting past
  the end of the file, so pick a longer clip or shorten the scene.
- The searched track is the right length and the wrong licence, so nothing survives the gate:
  synthesize the bed instead of fetching one the person cannot publish.
