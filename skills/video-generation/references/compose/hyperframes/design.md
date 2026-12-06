# Looks: palette, type, captions

A palette is one decision, not a mood board: a background, one ink, one accent, one surface. Pick a
direction, take its hex values as written, and use nothing outside it in that piece.

## Four directions

| Direction | Background | Ink | Accent | Surface |
| --- | --- | --- | --- | --- |
| Dark premium | `#0B0B0F` | `#F4F1EA` | `#C9A227` | `#1A1A22` |
| Clean corporate | `#FFFFFF` | `#101828` | `#1D4ED8` | `#F2F4F7` |
| Bold energetic | `#12002B` | `#FFFFFF` | `#FF2E63` | `#2B0B4A` |
| Warm editorial | `#FBF7F0` | `#241E19` | `#C2410C` | `#EFE5D8` |

- **Dark premium** — near-black with one gold line reads as expensive, which is what a product nobody
  can touch needs.
- **Clean corporate** — one saturated blue on white is the only colour that survives small type, so
  a claim looks audited instead of advertised.
- **Bold energetic** — dark violet and an electric pink hold their contrast on a bright feed, where
  the first frame has to shout.
- **Warm editorial** — paper, ink and one burnt accent keep a long narration readable without a
  second colour competing with the voice.

## A type scale per frame shape

Sizes are pixels at the frame's own width: title line, body line, and the smallest thing allowed on
screen. One scale, four shapes, and no text below the floor.

| Frame | Title | Body | Floor |
| --- | --- | --- | --- |
| 1920x1080 | 96 | 48 | 28 |
| 1080x1920 | 110 | 56 | 34 |
| 1080x1080 | 88 | 44 | 28 |
| 2560x1080 | 112 | 56 | 32 |

- One weight per scale step, and at most two type families in a piece.
- A body line stays under about 42 characters; wider than that and the eye loses the return.
- A title that needs two lines is two titles: cut it.

## Captions

- The lower safe area: the bottom tenth of the frame is out of bounds, and a caption keeps about 6%
  of the shorter side as its own margin above it.
- One line, one thought. Two lines only when a name or a number has to stand alone.
- High contrast, always: light ink on a darkened bar, or dark ink on a light one. Never mid-grey
  over a busy picture.
- A caption is read at arm's length on a phone. If it fails that, the size is wrong, not the text.

## The contrast floor

Contrast is a hard rule, not a taste call: every text and background pair clears a 4.5:1 ratio for
body text and 3:1 for a title larger than 32 px. When a pair is close, change the surface and leave
the ink alone. Our own render runs the engine's contrast check during `validate` unless the render
asked to skip it, so a failing pair stops the render rather than shipping dim text.
