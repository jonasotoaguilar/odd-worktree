# Plan

Write the `plan` artifact first, with `artifact_write`. Nothing else starts before it: no script, no
search, no narration, no render.

## The brief

| Field | Holds |
| --- | --- |
| `title` | what the piece is, in the words the person used |
| `platform` | one of `16:9`, `9:16`, `1:1`, `21:9` |
| `target_duration` | the length in seconds the cut is held to |

## The four shapes

| `platform` | Frame | fps | Duration cap |
| --- | --- | --- | --- |
| `16:9` | 1920x1080 | 30 | none declared |
| `9:16` | 1080x1920 | 30 | 180 s |
| `1:1` | 1080x1080 | 30 | 60 s |
| `21:9` | 2560x1080 | 30 | none declared |

- A timeline size outside those four is refused, and the render takes its encoder settings from the
  profile the size belongs to. Write the exact size into the timeline later, not an approximate one.
- Nothing cross-checks `platform` against the timeline size. Keep the two equal yourself.
- `file_import` answers whether an own picture fits that frame, and `own-media.md` says what to do
  with the verdict.

## The duration budget

- Split `target_duration` over the scenes and write the seconds of each one down before the script
  exists, so the script, the shot list and the timeline answer the same number.
- The composed picture measures `sum(segment durations) - sum(crossfade durations)`: a 0.5 s crossfade
  starts its segment half a second before the previous one ends. Budget that overlap, or the cut
  lands short of the plan.
- A narration clip placed at `start` must fall inside that length, and a clip that runs past it is a
  re-plan of this phase, not a trim in the next one.
- Respect the cap of the shape. A `9:16` piece past 180 s and a `1:1` piece past 60 s are outside
  what the profile declares, and no later phase will refuse them for you.
- Every shot of the cut — a still or footage — is a search, a fetch and a licence to record, because
  a file the tools did not record cannot be named in the timeline. A plan that needs twenty of them
  is a plan to cut down first. With a local model configured the shots are generated instead, and
  nothing is fetched: the shot is a prompt (`clip-craft.md`), and the sample gate stands where the
  fetch stood.
- A generated shot is one generation long, at most: the reach of each entry is `generate.md`'s to
  state, and a scene written longer is a scene to split here, because nothing chains two generations.
- A generated clip arrives at the model's own rate, not the 30 this table writes; the render converts
  it (`compose.md`), so the rate is not a decision this phase takes.
- No more than three shots of one kind in a row — a clip, a still, a caption card — without a change:
  a longer run reads as a slideshow, and no later phase will fix it.
- Ask one question of the plan: could this video be about any other product or subject? If it could,
  the plan is not specific enough yet.
- Ask which target the piece is for, in the same message, and never choose it for the person: the
  target decides the shape, and what changes per medium is `publish.md`'s to state.

## The approval gate

- Ask in one message: title, platform, length, scene count and the seconds of each scene.
- Write no script until the answer arrives.
- A change of platform, length or story comes back to this phase and is re-approved. This approval
  never covers the narration sample and never covers a render.
