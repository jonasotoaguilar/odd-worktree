# Review

The last pass before anything is delivered. It reads the file that exists; it does not make a new
render to make a number look better.

## The review pass

1. `probe` the render: its duration in seconds and its `width`x`height`. Report the numbers you got.
2. Compare that duration with `plan.target_duration` and with the timeline's own length — the sum of
   the segment durations minus the overlaps of the junctions. They agree, or one phase is wrong, and
   more than five percent away from the target is that phase to name and fix, never a rounding to
   accept.
3. Compare the size with the planned shape. A `1:1` cut that answers 1080x1920 is a plan that was
   never followed.
4. Read the captions off the picture at each cue. They are burned in by `ffmpeg` only, in a 48 px
   style with 40 px side margins and a 60 px bottom margin written at the timeline's own size, so a
   tall frame gives that text a smaller share of the picture than a square one. A caption that
   touches the frame edge, overlaps the previous one or leaves before it can be read is a compose
   phase to fix.
5. Listen to the mix at the same time as the picture. Narration and picture start together, the music
   sits under the voice, and the last word is not cut off. The integrated target is the timeline's
   `loudnorm_target`, -14 LUFS unless the piece says otherwise and -24 to -9 is the range; the true
   peak is fixed at -1.5 dBTP and is not a setting.
6. Check every licence: each manifest entry has a `licence`, a stock entry has its `author` and its
   `licenceUrl`, a CC-BY track carries its `attribution`, and a synthesized bed says "generated
   locally". An attribution that exists only in your answer is not recorded.
7. Repeat the determinism line the engine gave you, word for word.

## A generated clip

A clip this package generated carries no licence to read and no provider to blame, so the check is the
picture, and the numbers come from `probe` on the clip in `assets/`, not on the render.

- Duration measured against the duration asked for. They differ, and both are honest: `seconds`
  becomes a frame count of the form `4k+1` at the model's own rate, and the record stores that count
  divided by that rate. A clip far off what was asked is a wrong `seconds`, not a wrong file.
- Size and frame rate against the plan. The size has to be the shot the scene plan described, at a
  model preset. The rate is the model's own, not the timeline's 30; the render converts it, so two
  different numbers are both correct. What is not correct is a picture size the plan never asked for.
- The sample gate is the visual check, and the only one: play the clip and watch for a deformation
  of the subject from frame to frame, flicker, a second subject that walked in, text that appeared, a
  camera move nobody asked for, a clip that is frozen. Name what you see, and when.
- Every finding names the clip and a time — `shot-3.mp4`, 1.4 s — and a critical one (a deformity, a
  wrong subject, movement that reads as a morph) carries its concrete fix: the simplified prompt, the
  frozen camera, the other seed. A finding with no fix is not a finding.
- At most three takes for one shot. A fourth is the person's decision, because it spends their
  machine's minutes.

This package has no automated frame-quality measure — nothing here reads a frame and scores its blur,
its exposure or its contrast — so that judgement is the person's eye at the sample gate, and this is a
known gap, not a step to skip.

It transcribes the render's audio nowhere either and compares it with nothing, so the ear check of
step 5 is the whole check on what is said: the same kind of gap, declared the same way.

## When a check fails, the phase to fix

| What you see | Fix in |
| --- | --- |
| The file is shorter or longer than the plan | `compose`: the timeline's durations and overlaps |
| A caption sits outside the safe area or runs long | `compose`: the caption's `start` and `end` |
| A caption and the narration disagree | `script-voice` first, then `compose` |
| The music does not land on the cuts | `music-audio`: re-synthesize from the timeline's own cuts |
| The voice is buried, or the bed is too loud | `music-audio`: the music volume and the loudness target |
| A licence or an author is missing | `stock` or `music-audio`: fetch or search again and record it |
| A generated clip missed its length or its picture size | `generate`: the `seconds` and the `size`, then one more take |
| A hyperframes step refused | `hyperframes`: fix the composition, and only that |
| The probe states no duration | `compose`: the file, not the probe |

Never fix these by re-rendering with another engine, another option or another provider: a check that
fails is a phase to revisit, and every gate that phase passed is passed again.

## What the report holds

- The output file and its duration and size.
- The determinism line, as given.
- Every licence, author and attribution, in the words the manifest records.
- Any refusal, verbatim, with the step it named.
- What the person still has to do, when the answer is not a finished piece, and the target the
  package was made for: the folders land where `publish.md` says, and nothing there is uploaded.
