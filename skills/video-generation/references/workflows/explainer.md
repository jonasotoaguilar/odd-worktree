# Explainer

Stock footage under a narration, with a music bed. The full run of this skill, and the shape it is
built for.

## Phase order, and what differs

1. `preflight` for `video`, `tts` and `music`.
2. `plan`: `16:9`, one idea per scene, six to ten scenes. A minute to two and a half minutes is the
   usual length.
3. `script`: one scene per idea, two spoken sentences each.
4. `narrate` with `sample: true`; gate; then the batch.
5. `scene_plan`, then `stock_search` for landscape footage, one pick per scene, and `stock_fetch`.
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
- A stock clip is shorter than its segment plus the in-point. The render refuses it as starting past
  the end of the file: pick a longer clip or shorten the scene.
- The searched track is the right length but the wrong licence, so nothing survives the gate. That is
  an answer: synthesize the bed instead of fetching a track the person cannot publish.
