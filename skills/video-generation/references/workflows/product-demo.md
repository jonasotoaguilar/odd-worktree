# Product demo

Stills and a few stock shots, with on-screen text instead of a voice, or a minimal narration. Thirty
to ninety seconds in `16:9`; at most sixty in `1:1`, its cap.

## Phase order, and what differs

1. `preflight` for `video` and `music`; `tts` only when a voice is wanted.
2. `plan`: the shape, the length and the one thing the piece shows. Six to ten scenes.
3. `script` is written when there is a voice. With none, the words live in the captions.
4. `scene_plan`: `image` for the stills, `video` for the stock shots, a slow `motion` on each still.
5. `stock_search` and `stock_fetch` for every shot, the product included: a generated still has no
   operation that records it into the production, so it cannot be a segment.
6. `music_synthesize` or `music_search`; a bed alone needs no voice to sit under.
7. `timeline`, with captions that say what the shot shows, and `render`.

## The gates that matter

- The plan: the length of a demo is a decision, not an outcome.
- The narration sample, only when there is a voice; with none there is no sample to gate.
- The timeline, before the render.

## Two or three ways this goes wrong

- A still too small for the motion asked for. The motion crops from an upscaled copy, so it looks
  soft: use `none`, or a still with more pixels.
- Captions in the team's vocabulary instead of the customer's. Write what a customer sees.
- No `audio` block at all: the render is silent, which is correct here. With music and no voice the
  bed is compressed against nothing, so set its volume by ear and check it on the review.
