# Product demo

Stills and a few shots, with on-screen text instead of a voice or a minimal narration: thirty to
ninety seconds in `16:9`, at most sixty in `1:1`.

## Phase order, and what differs

1. `preflight` for `video` and `music`; `tts` only when a voice is wanted.
2. `plan`: the shape, the length and the one thing the piece shows. Six to ten scenes.
3. `script` is written when there is a voice. With none, the words live in the captions.
4. `scene_plan`: `image` for the stills, `video` for the stock shots, a slow `motion` on each still.
5. `stock_search` and `stock_fetch` for every shot; with a local model, one `video_generate` sample
   per shot instead, gated. The product's own photo enters with `file_import`, which answers its own
   `fit:` line, and drives an image-to-video entry: never an invented product (`generate.md`); the
   size to bring and the verdict are `own-media.md`.
6. `music_synthesize` or `music_search`; a bed alone needs no voice to sit under.
7. `timeline`, with captions that say what the shot shows, and `render`.

## The gates that matter

- The plan: the length of a demo is a decision, not an outcome.
- The narration sample, only when there is a voice.
- The timeline, before the render.

## Two ways this goes wrong

- Captions in the team's vocabulary instead of the customer's: write what a customer sees.
- No `audio` block at all renders silent, which is correct here. With music and no voice the bed is
  compressed against nothing: set its volume by ear and check it on the review.
