# Generating a clip locally

## When the pixels are generated

The `video` section holds ONE option, so a production is all stock or all generated. With `pexels` or
`pixabay` the pixels come from `stock_search` and `stock_fetch`, and `video_generate` refuses; with a
`wan*` entry configured, stock refuses and this operation is the only source of pixels. `file_import`
and the other operations work under either option, so the person's own footage and photos mix with
generated clips in one production; stock beside generated stays refused: a production's pixels come
from its one option.

- The model is the section's option, not an argument: `video_generate` takes no model, provider or
  engine, and nothing in this file chooses one.
- An entry that lists text and image tasks takes a still as its first frame; a text-only entry says
  so instead of ignoring it.

## The prompt, in five slots

A prompt fills five slots in this order. How to write and review one — the length, the terms a model
confuses, the pass over the draft — is `clip-craft.md`'s subject, not this file's:

| Slot | What it fixes |
| --- | --- |
| subject | the one thing in frame, named plainly |
| subject motion | what that thing does: one verb, one slow action |
| scene | where it happens and the light |
| spatial relation | what sits beside or behind what, so the frame has depth |
| camera | one move: static, a slow push in, a slow pan |

- One clip is one moment and one move.
- Write what is in frame, never a note to a camera operator and never a list of settings.
- The prompt is recorded verbatim, so write it as the clip should be described when it ships.

## What a video model cannot do

| Ask for | Instead |
| --- | --- |
| readable text: a sign, a caption, a wordmark | the scene without the words; text is a compose step |
| several faces talking in one clip | one face, or none; the voices come from `narrate` |
| a specific real person's likeness | a described stranger; never a name |
| exact timing: a beat, an action landing on a cut | a longer clip, and the cut placed in the timeline |

## The call

`video_generate` takes `prompt` and, optionally, `seed`, `seconds`, `size`, `from_asset` and `confirm`.

- The first call answers the code confirmation_required and names the model, the frame count, the size
  and that the run is slow. It spends nothing and loads no model.
- Call it again with `{ confirm: true }` once the person approves. Nothing is remembered between the
  two calls, so the flag is the whole approval.
- `seed` is an integer from 0 to 4294967295. Given one, it is used and reported; given none, one is
  drawn and reported. Read it back from the answer; the determinism section says what passing it
  again promises.
- `seconds` is converted at the model's own frame rate and snapped to the frame count that model
  accepts; a value outside its range is refused with a sentence that states the range.
- `size` is one of the model's own presets, written `<width>x<height>`, and both sides are snapped to
  multiples of 16. A size the model does not offer is refused, and the refusal names the list.
- `from_asset` names a still this production already recorded and conditions the first frame on it.
  The 1.3B entry is text-only and refuses it: choose an image-to-video entry, or generate from the
  prompt alone.

A frame count is of the form `4k+1` and never fewer than 5 frames, and one call answers one clip, so
one generation reaches this far:

| Entries | Frames | At the entry's own rate |
| --- | --- | --- |
| `wan21-t2v-1.3b-q4` | 81 | 16 a second: about 5.06 s |
| the three 5B entries | 121 | 24 a second: about 5.04 s |

## A product the person has

A generated still cannot stand in for a real product and an invented one is never an option. Import
the person's own photo with `file_import`, then pass its id as `from_asset` on an image-to-video
entry: the clip moves the real object.

## When a generation fails

A failure ends the step: report the sentence it answered, verbatim, and stop. Never swap in stock, a
still, another option or a shorter clip, and never retry for different pixels.

## Determinism

The answer, the recorded asset and the confirmation carry `determinism: seeded`. A rerun with the
same seed, prompt, size and frame count asks for the same clip, but the bytes are not promised
identical: a different driver, backend or binding version can change them. To reproduce a clip, read
the seed the answer printed and pass it back; to get a different take, change only the seed.

| Operation | What a rerun promises |
| --- | --- |
| `file_import`, `stock_fetch`, `music_fetch` | the same bytes, by content digest |
| `stock_search` | the same list, in a fixed order |
| `music_synthesize` | byte-identical for the same cuts, duration, mood, tempo and seed |
| `narrate` | not seeded: a voice may answer different audio, and only the stored digest is stable |
| `video_generate` | `seeded` |
| `video_compose` `render` | `guaranteed` on ffmpeg, `not guaranteed` on HyperFrames |

## What the record says

A generated clip is recorded with the model id, the binding version, the backend, the seed the run
really used, the frames, the size, the duration and the clip's digest. It carries no licence and no
author, because nobody licensed it to you: report those facts and claim no rights, unlike the stock
entries that carry their provider's licence in the same manifest.

## Limits to say out loud

- The model runs locally and slowly: a clip can take minutes of the machine's own work, which is what
  the sample gate is for.
- The frame rate belongs to the model and is not confirmed by the API: the duration in the answer is
  the one ffprobe measured on the file ffmpeg encoded, so it can differ from the seconds asked for.
- A clip longer than one generation is out of this slice. Do not chain segments, and do not promise
  a length it cannot reach.
- Speed, quality and memory are unmeasured until a real run on the person's own device.
