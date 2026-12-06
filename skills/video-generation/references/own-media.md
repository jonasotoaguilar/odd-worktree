# The person's own media

An own file enters through `file_import` (`stock.md`), under any configured option. Nothing is added
for it — no artifact, no gate, no phase. What changes the result is the size the file arrives at, and
what the `fit:` line of that answer says about it.

## What size to bring

- A still takes the frame's pixels at least, and twice the frame's pixels when it will take a zoom or
  a pan: why a move needs that headroom is `compose.md`'s.
- Capture at twice the pixel density the frame needs, and crop to the shape of the video before
  importing. What the render does with a shape that differs is `compose/ffmpeg.md`, so a capture
  already in the frame's shape is the one that leaves the bars out.

## Reading the `fit:` line

One verdict per imported file, against the frame `plan` fixed:

| `fit:` says | What to do |
| --- | --- |
| `fits` | nothing: both sides already reach the frame |
| `upscaled <factor> times` | bring a larger capture; or set that segment's motion to `none`; or accept the softness and say so in the report |
| `padded` | choose the bars on purpose, over a background that matches; or capture again at the frame's shape |
| `not checked` | nothing was compared: write `plan` first, or import a file whose picture size the probe reports |

- `upscaled ... and padded` carries both answers: more pixels, and the bars decided.

## A screen the person wants shown

A screenshot of an interface goes directly into a shot. It never goes to a model as a generation
input: `from_asset` is for a background or an ambience behind a shot, never for the screen the person
wants shown. `generate.md` states what a model keeps of the text in a picture.

## One capture, reused

The same file in several shots is the consistency anchor: same capture, same crop, same grade in every
shot that shows it. A second capture of the same screen resets the look.

## A frame in a device, or a floating window

Only when the configured `engine` is `hyperframes`: draw the device or the window as markup and place
the still inside it — the frame is drawn, the picture stays the capture. How is
`compose/hyperframes/composition.md` (the root, the clips, the layout); the palette and type sizes are
`compose/hyperframes/design.md`; the pin is `hyperframes.md`. On `ffmpeg` the shot does not exist: the
still goes in full frame.
