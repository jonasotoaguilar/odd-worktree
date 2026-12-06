# Motion and timing

Motion is why this engine was chosen, and it is also where a render breaks: a clock, a random number
or a second writer turns a composition into something nobody can reproduce.

## What may animate

The allowlist is closed. Animate these and nothing else: `opacity`, `x`, `y`, `scale`, `rotation`,
`color`, `backgroundColor`, `borderRadius`, and the transform helpers built on them.

Show and hide with `opacity`: never animate `display` or `visibility`. A property that changes layout
makes the frame depend on the order tweens landed in, and a hidden element still occupies its box.
Move with transforms, and let a timed clip be on screen only while its own window is open.

## The determinism bans

Each of these makes two runs differ, or makes a frame depend on something outside the file.

- **Render-time clocks.** `Date.now()` and `performance.now()` are banned in anything the render
  reads. If a value has to grow, drive it from the timeline's own position.
- **Unseeded randomness.** `Math.random()` is banned. Use a seeded PRNG with the seed written in the
  file, so the same seed draws the same frames on every run.
- **Network at render time.** No `fetch`, no font or image loaded while frames are drawn. Everything
  the render needs is in the workspace before it starts.
- **Interaction state.** No hover, scroll, pointer or focus state may decide what a frame shows: the
  render never moves a mouse, so that frame would never be drawn.
- **Infinite repeats.** `repeat: -1` never ends, so the render has no last frame. Compute a finite
  count from the root's `data-duration` and the tween's own length.
- **One property, one writer.** When two timelines drive one property of one element, GSAP's overwrite behaviour picks the winner per render and the outcome can flip between runs, so never drive one property of one element from two
  timelines at once: the winner depends on registration order. One owner per property.

## The three-scene blueprint, 30 seconds

| Scene | Window | What is on screen |
| --- | --- | --- |
| Hook | 0-3 s | one idea, one line, one picture, readable before it moves |
| Body | 3-27 s | one claim per scene, cutting on the narration's beats |
| Close | 27-30 s | the title again, then the call to action |

- The hook buys the next three seconds: one idea only, and nothing that needs reading twice.
- In the body a claim owns its scene; cut where the narration lands, not on a fixed interval.
- The close holds. The last three seconds belong to one line, and the fade finishes inside them.
- Captions live in the lower safe area, one line, high contrast, never across the subject's face.

## Easing and stagger, as rules

- Enter fast, leave slow: an entrance of 0.3-0.5 s with an ease-out, an exit under 0.2 s.
- One direction of travel per scene; reverse it only to say an element is going back.
- Stagger siblings by 0.05-0.12 s in reading order. More than that reads as a second event.
- Hold a finished state for at least 0.6 s before the next change: a viewer has to see it settle.
- Ease transforms and opacity, and never animate a property that reflows the document.
- A piece that does not do one of three jobs — reveal, direct attention, show a change of state —
  is deleted, not kept because it was already written.
