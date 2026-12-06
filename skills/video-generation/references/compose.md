# Compose

Write `timeline` last, when every file it names is recorded in `assets.json`: it transcribes earlier
decisions, it is not a second design pass.

## The document

- `segments`: a non-empty array. Required.
- `width`, `height`, `fps`: positive whole numbers. The size must be one of the four shapes —
  1920x1080, 1080x1920, 1080x1080, 2560x1080 — because the render takes its encoder settings from that
  size's profile.
- `audio`: optional; without it the cut renders silent.

A worked two-segment example, square:

```json
{
  "width": 1080, "height": 1080, "fps": 30,
  "segments": [
    {
      "id": "shot-1", "kind": "image", "file": "image-01.png", "duration": 3,
      "motion": { "type": "zoom_in", "strength": 1.2 },
      "caption": [{ "text": "Most people never finish the first draft.", "start": 0.3, "end": 2.6 }]
    },
    {
      "id": "shot-2", "kind": "image", "file": "image-02.png", "duration": 3,
      "transition_in": { "type": "crossfade", "duration": 0.5 },
      "motion": { "type": "pan_right" }
    }
  ],
  "audio": {
    "narration": [{ "asset": "narration-01", "start": 0.2 }],
    "music": { "asset": "music-01", "volume": -18, "fade_in": 1, "fade_out": 1 },
    "loudnorm_target": -14
  }
}
```

It composes to 5.5 s: 3 + 3 minus the 0.5 s the crossfade overlaps.

## One segment

| Field | Rule |
| --- | --- |
| `id` | non-empty and unique in the timeline; it is the name a report uses |
| `kind` | `image` or `video` |
| `file` | ONE file name inside `assets/`, as `assets.json` records it. Never a path |
| `duration` | seconds, greater than zero |
| `in_seconds` | `video` only, from zero; the in-point inside the clip |
| `motion` | `{type, strength?}` |
| `transition_in` | `{type, duration?}`, the junction BEFORE this segment |
| `caption` | a list of `{text, start, end}` in seconds local to the segment |

## The closed sets

| Field | Values |
| --- | --- |
| `motion.type` | `none`, `zoom_in`, `zoom_out`, `pan_left`, `pan_right` |
| `motion.strength` | number greater than 1 and at most 2; 1.15 when omitted |
| `transition_in.type` | `cut`, `crossfade` |
| `transition_in.duration` | `cut`: zero or omitted; `crossfade`: greater than zero, and no longer than either segment it joins |

- A motion crops an upscaled copy, so a small still goes soft: use `none` for one that cannot survive
  it.
- A crossfade shortens the cut by its own duration and starts the segment inside the previous one;
  caption times stay local, so a caption at 0.1 s appears while the previous shot still fades out.
- A caption needs `end` after `start` and `end` within the segment's `duration`. Captions are burned
  into the picture and read from it alone, at the timeline's own size — 48 px text, 40 px side
  margins, 60 px bottom — so the same figures cover less of a 1080x1920 frame than of a square one,
  and a tall piece needs its own reading check.
- The `ffmpeg` burn-in runs no contrast check, so read each caption against the footage by eye; the
  other engine's `validate` is what measures it.
- The first segment has nothing before it, so leave its `transition_in` out.
- Two segments may not share one `id`, and a `file` that `assets.json` does not list is refused.

## A clip whose own rate is not the timeline's

A generated clip carries the model's rate, 16 or 24 a second, and the timeline carries 30. The render
scales and pads the clip to the timeline's frame, then through ffmpeg's `fps` filter at the timeline's
`fps`: frames are dropped or duplicated onto that grid, so the clip's own rate is not kept and both
numbers are correct. A `video` segment that runs past the length probe reads on its file is refused
before the render starts.

## The audio block

- `narration`: a list of `{asset, start}`; `asset` is an `id` of `assets.json`, `start` seconds from
  zero and below the timeline's length.
- `music`: `{asset, volume?, fade_in?, fade_out?, ducking?}`. The ranges of all of it, and the loudness
  target, are in `music-audio.md`; the shape is all this document decides.
- `loudnorm_target`: the integrated loudness in LUFS.
- An `asset` that the manifest does not list is refused.

## What render verifies, before it renders

In this order, so a refusal leaves the file system untouched:

1. the `engine` section has a ready option; nothing here is a parameter of the call.
2. ffmpeg is ready, in both engines, because it encodes and muxes.
3. `html` is present for `hyperframes` and absent for `ffmpeg`. Either mismatch is one fixed sentence.
4. the timeline validates — segments, size, frame rate — and the `audio` block validates.
5. every segment `file` and every audio `asset` is listed in `assets.json`, and every file matches its
   recorded SHA-256.

Then it writes `renders/final.mp4` and `render.json` (`engine`, `output`, `duration`), replacing the
old ones and clearing the scratch cut, the burn-in and the mixed track.

## What probe answers

`probe` takes `slug` and `file` — one name inside `assets/` or `renders/` — and answers the duration
in seconds and the picture size as `width`x`height`. A still has none, and "not stated by ffprobe" is a
complete answer for one. Report both numbers, not a description of them.

The two calls look like `{operation: 'render', slug: 'square-teaser'}` and
`{operation: 'probe', slug: 'square-teaser', file: 'final.mp4'}`. Neither carries an engine.

## The two render parameters

`render` also takes `quality` — `draft`, `standard` or `high`, and `standard` when omitted — and
`noContrast`, a boolean defaulting to false. They are the call's only optional parameters, and only
the `hyperframes` engine reads either. A quality outside the closed set, or a `noContrast` that is not
a boolean, is refused before anything renders: name the quality you want, and leave the pair out
otherwise.

## The base engine's own numbers

What `ffmpeg` builds — profiles, filters, determinism flags, audio path — is in `compose/ffmpeg.md`,
read when the render is the question.
