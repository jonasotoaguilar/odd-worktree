# The composition document

One HTML file is the whole composition. Four things in it are load-bearing: the root form, the
clips, the height chain, and the one timeline.

## Two root forms, never mixed

- **Standalone.** A `<div data-composition-id="X" data-width data-height data-duration [data-fps]>`
  sitting directly in `<body>`. Never inside a `<template>`: a standalone root in a template is never
  mounted.
- **Sub-composition.** The root goes INSIDE `<template>`, and the host slot in the parent loads it
  with a `data-composition-src` attribute. The id written on the slot that hosts it has to match the
  inner one, character for character; a mismatch renders the empty state.

The render length comes from the root's `data-duration`, never from how long the timeline happens to
be. `data-fps` is optional and only ever states what the caller already renders at.

## Clips

Every timed piece is a `<section class="clip">` carrying `data-start` (seconds from zero),
`data-duration` (its own length) and `data-track-index` (which layer it stacks on).

A clip that carries media adds `data-media-start` (the in-point inside the file), `data-volume`,
`data-has-audio` (true or false), `data-layer` and `data-end`.

## The sized root, and the silent collapse

The sized root must be an explicitly sized box in pixels. Every ancestor down to the element that
says `height: 100%` must resolve a height of its own. One link in that chain without a height and the
flex or percentage child collapses to zero: a valid document, an empty frame, and nothing in lint or
validate that mentions it. The chain is yours to check by reading it, because no step reports it.

## One timeline, built synchronously

- Exactly ONE GSAP timeline, `gsap.timeline({paused: true})`, per composition.
- Built synchronously in the page load path, never inside a promise, an async function, a timer or a
  fetch handler: an asynchronous build leaves a frame with nothing registered.
- Registered as `window.__timelines["<data-composition-id>"]`, the same string the root declares.
- Tweens go on that timeline; its own paused state is what keeps a frame from racing the animation,
  so a render-critical move is never started with `play()`.
- An animation that must be there at time zero starts there. Nothing is seeded by waiting.

## The layout contract

- The frame is a fixed pixel box; nothing about it is responsive.
- A scene container covers the frame edge to edge, and uses `box-sizing: border-box` so its own padding stays inside.
- Lay out with padding, flex, grid and `max-width`. Absolute positioning is for layers and
  decoration, never for the flow that decides reading order.
- Text stays inside its container and its block keeps a `max-width`.
- Measure text with `window.__hyperframes.pretext` before placing it, instead of letting the browser
  reflow mid-animation.
- A full-bleed fill goes on a CHILD that is `position: absolute; inset: 0`. Put that fill on the
  composition root instead and the frame can come out black.

## Ids, and where media may live

- Every `id` is unique across the assembled page, sub-compositions included. Inside a
  sub-composition, prefix every id with the composition id.
- A duplicate id on a `<video>` or an `<img>` renders blank: the browser keeps one and the other
  silently disappears.
- Every `<video>` and `<audio>` element belongs straight inside the host root, never wrapped
  inside a sub-composition template. The framework owns playback; you own the attributes.

## What the HTML may reference

- The composition is self-contained: no remote `src`, `href`, `srcset`, CSS `url(...)` or `@import`,
  no `data:` script, no `file:` URL, no `..` segment, and at most 1 MiB of HTML. The refusal happens
  before a byte is written.
- An asset is named by its bare file name relative to the workspace's `assets/` folder, and only a
  file the timeline already references is copied there.
- A `<script src>` may be a relative path under `assets/`, and nothing else.
- Text is authored as text, not baked into a picture: it stays sharp, it scales with the frame, and
  it fits inside the size bound.
