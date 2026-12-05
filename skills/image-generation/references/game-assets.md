# Generating the assets

What this is for: the concrete recipe for each kind of game asset — what the brief must say, which prompt blocks vary, what size and grid to aim at, which background mode the route can actually give, the measurement that decides pass or fail, and the fix for each way it usually fails. Open it at `SKILL.md` step 1, once the bible validates and the kind is named.

This is the reference for game kinds only. Every other kind has its own: `references/brand-assets.md` for a brand's raster work, `references/web-assets.md` for a page or a post, `references/icon-families.md` for an interface icon set, `references/product-and-marketing.md` for a product or an ad, `references/illustration-and-story.md` for an illustration or a sequence.

Every section below has the same six parts, in this order: brief fields, prompt recipe, size and grid, background mode, measured gates, failures and their routing. Read the section for your kind, not the whole file.

Commands use the same convention as `SKILL.md`: `python3 "$SKILL/scripts/<name>.py"`, run from the project root, `SKILL` set to this skill's directory. Exit 0 passes, 1 fails a check, 2 is a usage mistake or a missing file, 4 ran and published nothing.

## The shared recipe, before any kind

1. `art_bible.py prompt --asset <id> --delta "<one clause>"` composes eight blocks in a fixed order: USE CASE, ASSET, VIEW, STYLE LOCK, SUBJECT, LOCKS, DELTA, EXCLUDE. The style lock and the exclusion list are copied byte for byte from `locks`; USE CASE from `concept`; LOCKS from `technical` and `animation`.
2. Vary only ASSET, VIEW, SUBJECT (by choosing the id) and DELTA. If you find yourself editing USE CASE, STYLE LOCK, LOCKS or EXCLUDE to make a run work, the bible is wrong, not the prompt: stop and take it to the person.
3. One hero first: one call, verify it against the bible by eye, and only then produce the rest of the set.
4. Every asset records its own recipe; a set is a list of recipes, never "the same but different".

The bible carries three asset-bearing lists: `characters[]`, `environments[]` and `subjects[]`. An object that is its own subject — a prop with its own palette, an icon, a UI element, an effect — gets its own `subjects[]` entry (`kind: product` or `kind: scene`) with its brief, shape and materials, and is then composed with `--asset <subject-id>` like any other asset; that is the route to prefer, because the entry carries the object's own colours and form.

The host-environment route stays for a game prop whose palette and light genuinely belong to the place it lives in: compose it from the environment entry (`--asset tower-hall`) with a delta clause that names the object, its size and its view, for example `--delta "the only subject is a single 16x16 iron floor grate seen from directly above, no walls, no character"`. The SUBJECT block then describes the host place rather than the object, which is the price of that route: the measured gates below are what keep the object on spec.

The tool cannot be told a size on the subscription or provider routes: `size`, `steps` and `seed` are local-only and are refused elsewhere with one fixed sentence. So a hosted route returns whatever it returns, and the pixel-accurate size comes from regridding afterwards (`pixel_normalize.py`), never from asking.

## Character sprite and turnaround

**Brief.** Which character id from the bible, which view or views (`required_views`), the final logical size (for example 32x32 or 64x64), the pivot (`pivots.character`), whether this is the hero that will anchor the family, and the game scale ("a person is 16 px tall on a 320x180 screen").

**Prompt.** `--asset <character-id>`; VIEW comes from `required_views`, so make one call per view rather than one wide image of three views. DELTA carries the pose, the facing and the frame ("standing, facing right, full body, no cropping, the lantern arm away from the body"). The identity sentence is the character's `identity_recap` and it must not be reworded between views, or the two views will be two characters.

**Size and grid.** Decide the logical size first, generate much larger, then regrid: `pixel_normalize.py art/staging/<file> --out art/assets/character/<id>_front.png --logical-size 32x32 --scale 4`. A generative model cannot place a pixel grid; it can place a silhouette, a palette and a light direction, and those are what you judge before regridding. Keep the raw staging file: the regrid is lossy and irreversible.

**Background.** Alpha is required, so the mode is `native_alpha` on a route that has it, and `chroma_key` (flat `#FF00FF`, or the project's key) everywhere else. Decide before generating (`references/alpha-and-formats.md`).

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/character/lamplighter_front.png \
  --expect-size 32x32 --require-alpha --max-colors 16 --edge-touch forbid --pivot bottom-center
python3 "$SKILL/scripts/asset_report.py" art/staging/<raw>.png --require-alpha
```

Pass: exit 0, `problems` empty — exact size, an alpha channel with at least one fully transparent pixel, no baked checkerboard, colour count within the palette rule, nothing touching the four edges, the bottom-center pivot of the visible bounding box inside the cell. A turnaround passes the same checks per view, plus a comparison sheet so the person can see them side by side: `contact_sheet.py art/assets/character/<id>_*.png --out art/staging/<id>_turnaround.png --cell 128`.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Silhouette unreadable at final size | New DELTA clause about the shape and the outline width; regenerate from the baseline |
| Two views of the same character differ | Rebuild the call: same `identity_recap`, one view per call, same palette roles |
| Subject touches or is cut by the edge | DELTA adds framing words ("full body, breathing room on all sides"); do not crop the art to pass the check |
| Colours over the palette | Quantise with `pixel_normalize.py --palette <project palette>` if the composition is right; regenerate if the palette is wrong |
| Transparent request came back opaque | Route without native alpha: switch the mode to `chroma_key` and run `key_to_alpha.py`; never call a magenta background transparent |
| A `--pivot` failure with the art centred | The cell is wrong, not the art: check the canvas in the bible against the engine's cell |

## Animation

**Brief.** Which action from `animation.actions[]`, its frame count, its `loop_policy`, the fps, the directions the camera needs, the anchor, and one line of timing that says where the weight is.

**Prompt.** One call per frame is the honest route: `--asset <character-id> --delta "walk cycle frame 3 of 6, contact pose, facing right, body 2 px lower than frame 2"`. A whole action drawn as one strip in a single call, then sliced, is the cheap route: `--delta "one horizontal strip of 6 evenly spaced frames on a flat key colour, equal gaps, same character, same scale, walking right"`. The cheap route produces drift — the model redraws the character six times with nothing forcing it to agree — so it is acceptable only when the frames are then measured and aligned, and only for short, fast actions where the eye cannot compare.

Why independent frames drift: each call is a fresh sample from the prompt, and a hosted route has no seed to hold it. Six calls, six slightly different characters. What fights it: the locked blocks, the same `identity_recap` verbatim, one approved hero first, and the anchor pass below.

**Size and grid.** One cell size for the whole action, set by `technical.canvas`. Frames must be equal cells so the sheet can be cut and the anchor can be shared; a strip is generated larger and cut down.

**Background.** Alpha, same rule as a sprite: native where it exists, key colour plus `key_to_alpha.py` everywhere else. Never a painted checkerboard: a strip whose gaps are grey checks is a strip with no alpha (`asset_report.py` names it as a baked checkerboard).

**Measured gates.**

```bash
# cut a generated strip into frames
python3 "$SKILL/scripts/sheet_tool.py" slice art/staging/<strip>.png \
  --rows 1 --cols 6 --frames 6 --out-dir art/staging/<id>-walk-frames
# put every frame on one canvas around one anchor
python3 "$SKILL/scripts/sheet_tool.py" align art/staging/<id>-walk-frames/*.png \
  --anchor bottom-center --out-dir art/staging/<id>-walk-aligned
# the cycle must close: seam against the motion baseline
python3 "$SKILL/scripts/sheet_tool.py" loop-check art/staging/<id>-walk-aligned/*.png --max-ratio 1.5
# the sheet plus its sidecar
python3 "$SKILL/scripts/sheet_tool.py" pack art/staging/<id>-walk-aligned/*.png \
  --name <id>-walk --clip walk --duration-ms 100 --loop-policy cycle --anchor bottom-center \
  --out-dir art/assets/character
```

Pass: `slice` produced exactly `--frames` files; `align` wrote one canvas per frame; `loop-check` exit 0, meaning the seam between the last and first frame is at most 1.5 times the average frame-to-frame difference (a closing cycle, not a jump); `pack` wrote `<name>.png` and `<name>.sheet.json` whose `frames`, `anchor`, `cell` and `clips{walk: {frames, duration_ms, loop_policy}}` match the bible. `duration_ms` is one frame's duration, so 10 fps is `--duration-ms 100`.

A `oneshot` action still needs its first and last frames measured: the seam check is meaningless for it, so compare frames for identity drift with `contact_sheet.py` instead and say in the report that `loop-check` was skipped and why.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Frames of one action are different characters | Stop drawing strips: one call per frame, same `identity_recap`, same palette, then `align` |
| Feet or lantern move between frames | The anchor is per-frame rather than shared: `align --anchor bottom-center`, never crop per frame |
| The cycle jumps at the loop point | The last pose is too far from the first: DELTA on the closing frame, or `--loop-policy pingpong` if the motion allows it |
| `loop-check` ratio over the cap twice | The action's key poses are not designed: change the timing note in the bible, not the prompt wording |
| Frame count wrong after slicing | The strip's gaps are uneven: slice with explicit `--rows/--cols/--frames` or abandon the strip route |
| Sheet cells differ in size | Frames were generated at different sizes: regenerate to one canvas, since `pack` pads rather than rescales |

## Props, items and icons

**Brief.** The object in one noun phrase, its gameplay read at final size, its cell size (often 8x8, 16x16 or 24x24), the view (usually a three-quarter or straight-on icon read, not the world camera), and its family ("all consumables are round-capped bottles with a coloured liquid").

**Prompt.** The object's own `subjects[]` id when it has one, otherwise the host environment id, plus a DELTA that names the single object, its material and its read: `--delta "the only subject is one 16x16 brass key seen straight on, thick bow, readable at 16 px, no background apart from the flat key colour"`. Props are composed from a bible entry, not invented in the prompt, because that entry carries the palette and the lighting — the object's own when it is its own subject, the place's when it is a prop of that place.

**Size and grid.** Generate large, regrid to the cell, and quantise to the palette: `pixel_normalize.py ... --logical-size 16x16 --colors 8 --binary-alpha 128`. An icon set is one family: draw the first, approve it, then every later icon is a delta on the same host with the same view words.

**Background.** Alpha. Native if the route has it, otherwise key colour. An icon sheet that ships as one image with grey behind the cells is not a set of icons.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/prop/key_iron.png \
  --expect-size 16x16 --require-alpha --max-colors 8 --edge-touch forbid --pivot center
python3 "$SKILL/scripts/contact_sheet.py" art/assets/prop/*.png --out art/staging/props.png --cell 96
```

Pass: exit 0; plus the family test done by eye on the contact sheet — same light direction, same outline weight, identical cell size, and each icon still readable at 2x.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Object unreadable at 16 px | Fewer details, one shape: DELTA names the silhouette and the single accent, not the decoration |
| Icon has a soft glow or shadow | Style lock bans it; if the lock already bans it, the render kind is wrong for this asset — change route, not words |
| Fringe of key colour around the object | `key_to_alpha.py --tolerance` too tight or too loose, or a subject containing the key: see `references/alpha-and-formats.md` |
| Set drifts after the fifth icon | Baseline discipline: regenerate each icon from the approved first icon's recipe, one delta each |

## Tiles, tilesets and tilemaps

**Brief.** Tile size and grid from `environments[].tile_size` and `architecture.modular_kit`, the material set for one tile (floor, wall, edge, corner), the camera (top-down, side-on, isometric), and whether the tile is a plain fill, a transition set, or a manual autotile.

**Prompt.** One material tile at a time, with a DELTA that asks for a texture that repeats: `--delta "one seamless 16x16 wet stone floor tile seen from directly above, texture continues past every edge, no border, no shadow at the edge"`. Transitions and autotile masks are a topology problem: generate the material, then cut it with masks drawn in the project's own tileset tool, or generate each edge variant as its own delta. A model asked for "a full autotile set" produces a picture of a set, not sixteen interchangeable tiles.

**Size and grid.** The cell is exact: `--expect-size 16x16` is the gate, so regrid with `pixel_normalize.py --logical-size 16x16`. Generate larger and never resample with a smooth filter: pixels are snapped, never blended, or the tile stops tiling.

**Background.** Opaque for ground and wall fills (a hole in a floor tile shows the void). Alpha for overlays: path pieces, decals, anything drawn on top of another layer.

**Measured gates.**

```bash
python3 "$SKILL/scripts/tile_check.py" art/assets/tile/tower_floor_16.png \
  --threshold 0.03 --proof art/staging/tower_floor_16_proof.png
python3 "$SKILL/scripts/asset_report.py" art/assets/tile/tower_floor_16.png \
  --expect-size 16x16 --max-colors 8
```

Pass: `tile_check.py` exit 0, meaning the mean difference between the opposite edges (left against right, and top against bottom, each on a 0..1 scale) is at most 0.03 and the 3x3 proof sheet shows no seam when tiled. Plus the exact size and the palette count. Look at the proof: the script measures the two opposite pairs and the proof shows all four edges against each other — a seam that only appears on one axis is a texture that wraps one way.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Visible seam in the 3x3 proof | The texture does not wrap: regenerate with the wrap sentence, or mirror-wrap the tile in the project's own tool and re-measure |
| Seam metric passes but the eye sees a grid | Repetition, not seam: vary with 2 to 4 approved variants per material and shuffle in the map; never rotate a tile whose light has a direction |
| Tile is 17x16 or 32x32 | Regrid to the exact cell, then re-measure; a near-miss cell multiplies across the map |
| Autotile edges do not meet | The mask topology is hand work: build the 16- or 47-tile set from one approved material, not from sixteen generations |
| Palette drift across a tileset | One material, one palette subset; quantise the whole set to the same palette file (`pixel_normalize.py --palette`) |

## Environments and parallax backgrounds

**Brief.** Which `environments[]` entry, its `layers` in back-to-front order, the screen or region size in logical pixels, the horizon line, the safe zone where gameplay must stay readable, and whether the layer repeats horizontally.

**Prompt.** `--asset <environment-id>` with a DELTA per layer: `--delta "the far wall layer only, no floor, no character, horizon two thirds up, repeating seamlessly to the left and right"`. Generate each layer as its own image with its own read; one image of a whole scene cannot be split into layers afterwards without inventing content at the cut.

**Size and grid.** The largest asset in the project, so the grid is generous: one logical pixel may be 4 screen pixels, and the layer must be regridded to exactly the width that tiles. A parallax layer that is 3 px off its repeat width shows a seam every screen.

**Background.** Opaque. Nothing behind the back layer exists, and a transparent hole in a sky shows the engine's clear colour.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/environment/tower-hall_far.png \
  --expect-size 320x180 --max-colors 24
python3 "$SKILL/scripts/tile_check.py" art/assets/environment/tower-hall_far.png --threshold 0.03
```

Pass: exact size, palette count, and — for a layer with `repeat_x` — `tile_check.py` exit 0 on the horizontal edge. Depth order, horizon continuity and the safe zone are eye checks made on a composite: put the layers in one preview and look at it before showing anything.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Layers do not line up at a repeat | The width is not the tile width: crop to the exact repeat, then re-measure |
| Horizon jumps between layers | The horizon is one number in the bible; regenerate the offending layer, never nudge it in an image editor |
| Gameplay unreadable over the layer | Contrast is a design decision: darken the far layer through the palette, and keep the safe zone clear |
| Layer contains a character or text | Exclusion list is not doing its job: add the specific noun to `locks.exclude` as a bible change |

## UI kits and HUD

**Brief.** Which surfaces (panel, button in its states, bar frame, icon slot), the nine-slice margins, the content-safe area inside each panel, the text colour and the maximum contrast target, and the screen resolution the kit is drawn for.

**Prompt.** Host environment id plus a DELTA naming one surface and its state: `--delta "one flat 48x16 button in its normal state, one pixel dark outline, no text, corners square, colour from the accent role"`. One surface per call; a generated "UI kit sheet" is a reference picture, not a deliverable.

**Size and grid.** Integer multiples of the nine-slice: a 16x16 corner needs a panel of at least 32x32, and the stretchable middle must be flat and colour-uniform so slicing cannot smear it. Regrid before slicing.

**Background.** Alpha, including the inner hole of a frame: a panel with an opaque middle cannot show the scene behind it. Nine-slice margins must be fully opaque or fully transparent in whole pixels, never semi-transparent.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/ui/panel_plate.png \
  --expect-size 48x32 --require-alpha --max-colors 6 --edge-touch allow
python3 "$SKILL/scripts/contact_sheet.py" art/assets/ui/*.png --out art/staging/ui-kit.png --cell 144
```

Pass: exact size, real alpha present, palette count, and the states readable side by side on the contact sheet with the same outline and light. `--edge-touch allow` is spelled out on purpose: it is the script's default, and for UI it is correct — a frame is supposed to reach its cell edges.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Sliced panel smears | The middle was not flat: regenerate with "flat uniform middle, no texture, no gradient", or move the slice margins outward |
| Text unreadable on the panel | Contrast, not blur: pick the palette role pair from the bible and re-measure with `--max-colors` |
| Button states drift apart | One baseline button, three deltas on it, same size and outline |
| Semi-transparent frame edge | `pixel_normalize.py --binary-alpha 128` after keying, and check the fringe share in `asset_report.py` |

## VFX and effects

**Brief.** What the effect communicates (impact, pickup, ambient), its frame count and lifetime, the blend the engine will use (normal or additive), its cell size, and whether it loops or plays once.

**Prompt.** Host environment id plus a DELTA naming the effect and its phase: `--delta "one frame of a small dust puff, three quarter view, light from the top left, no ground, no character, flat key colour behind"`. Effects are the one kind where a generated strip is usually acceptable: the shapes are abstract, so six redraws of a puff diverge far less than six redraws of a character.

**Size and grid.** Cell size from the animation entry; the effect must not exceed its cell or the engine will clip the flash. Regrid like any other pixel asset: a glow survives as a dithered ring, never as a blur, because a soft edge fails the fringe check.

**Background.** Alpha. Additive blending needs a black background instead of an alpha one in some engines: decide that in the bible before generating, and say it in the report — the manifest records the measurement, not the blend.

**Measured gates.**

```bash
python3 "$SKILL/scripts/sheet_tool.py" slice art/staging/<strip>.png --rows 1 --cols 4 --frames 4 \
  --out-dir art/staging/<effect>-frames
python3 "$SKILL/scripts/asset_report.py" art/staging/<effect>-frames/<frame>.png \
  --expect-size 16x16 --require-alpha --edge-touch forbid
python3 "$SKILL/scripts/sheet_tool.py" loop-check art/staging/<effect>-frames/*.png --max-ratio 2.0
```

Pass: the frame count, the cell size, real alpha per frame, and — for a looping effect — a seam ratio no worse than twice the motion baseline. An effect that plays once is measured for identity drift, not for closure.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Effect reads as a solid blob at 16 px | Fewer, larger shapes: DELTA names the core shape and the brightest pixel |
| Frames flash out of order | Fix the frame order in the DELTA ("frame 2 of 4, widest"), or reorder after slicing — order is data, not art |
| Whole cell filled with a glow | The glow is larger than the cell: reduce the effect or grow the cell in the bible |
| Additive effect looks like a rectangle | The background was baked: key it, or regenerate on black if that is the engine's blend |

## Portraits, key art and concept art

**Brief.** The purpose (a dialogue portrait, a storefront hero image, an exploration of a design not yet decided), the framing and camera, the resolution the image will be displayed at, and — for a portrait — which character and which expression.

**Prompt.** `--asset <character-id>` with a DELTA for framing: `--delta "waist-up dialogue portrait, three-quarter view, neutral expression, plain dark background"`. Concept art that explores an undecided design is the one case where the bible must be amended afterwards rather than obeyed: generate, look, decide, then write the decision into the bible and bump the version if it changes a lock.

**Size and grid.** No pixel grid requirement unless the project is pixel art: these are `hd` or `painted` renders and `pixel_normalize.py` must not be run on them. Publish at the size the display needs; a portrait scaled down by the engine loses more than one scaled down by design.

**Background.** `opaque` — and say so in the call, because `auto` on a route with native alpha may return a transparent image where a portrait wants a painted backdrop. No alpha requirement, no key colour, and `--require-alpha` must not be passed.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/character/lamplighter_portrait.png --expect-size 512x512
```

Pass: the expected size and no baked checkerboard. That is the whole mechanical gate — these assets are judged by the person against the bible, so the report names the rubric lines that were checked by eye and which were not checked at all.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Portrait does not match the sprite | The `identity_recap` was reworded: use it verbatim, and keep the palette roles as names |
| Transparent where a backdrop was wanted | `background: opaque` in the call; never post-fill a transparent hole with a flat colour and call it a backdrop |
| Concept art invents a new palette | Fine as exploration, not as a shipped asset: write the decision into the bible, bump, then regenerate the delivered asset |
| Small details unreadable when scaled down | Design at the display size: judge the image at the size it ships, not at 1:1 |

## Pixel art, honestly

What a diffusion model can do: place a silhouette, hold a palette it was given, obey a light direction, produce a texture that reads as a material, and iterate a composition.

What it cannot do: place a pixel grid, hold an exact cell size, produce binary alpha, keep the same character across independent calls, or produce a tile that wraps. Every one of those is a post-process or a measurement, never a prompt instruction.

The pipeline that respects that:

1. Ask for the composition, the silhouette, the palette and the light — the things the model is good at — in a large image.
2. Regrid with nearest neighbour to the logical size: `pixel_normalize.py <in> --out <out> --logical-size 32x32 --scale 4`.
3. Quantise to the project palette: `--palette art/palette.hex` (or `--colors N`).
4. Binarise alpha if the engine needs it: `--binary-alpha 128`, then re-measure the fringe share.
5. Re-measure at the final size with `asset_report.py --expect-size` — the checks are on the shipped file, never on the large one.

The fake-pixel-art test, all four of which a real pixel-art asset passes: no more distinct colours than the palette rule allows; every edge either fully transparent or fully opaque (fringe share near zero); every visible detail at least one whole logical pixel; and the image still reads at 1x with no resampling blur. A downscaled HD illustration usually fails at least two of those — colours and fringe — and the numbers are in `asset_report.py`.

## Drift signals

Drift is the slow divergence of a set from its baseline. Check for these before showing anything, and name the one you found:

- The palette gained a colour the bible does not have (check `colors` against the palette count).
- The light comes from a different corner than `lighting_direction`.
- The outline weight changed between two assets of the same family.
- The proportions moved: a character got taller, a head got smaller, a prop got thinner.
- The scale moved: the subject fills more or less of its cell than its siblings.
- The framing moved: the camera height or the view angle changed between assets.
- The style lock picked up a synonym: "flat shading" became "soft shading" between two prompts.
- An asset was generated from the previous attempt instead of the approved baseline.
- The background mode silently changed: `chroma_key` one asset and `native_alpha` the next, in a set that must look identical.
- The bible version differs between two assets that ship together (`asset_manifest.py check`).

## Regenerate from the approved baseline

When ANY of these is true — a check failed twice, the drift list names something, the bible bumped, the person asked for a variant — the next image is a regeneration from the approved baseline, not an edit of the last attempt:

1. Read the baseline's recipe from `art/asset-manifest.json`: its `prompt`, `prompt_sha256`, route, model, seed, tier and size.
2. Re-compose from the bible with the baseline's own `--asset` and the ONE delta clause that names the change.
3. Generate into `art/staging` with the baseline's recipe values that the route accepts — the same seed on the local route, never a seed elsewhere.
4. Re-run the same measurements with the same thresholds, in the same order.
5. Record the new file as a new entry or replace the id deliberately with `asset_manifest.py record --force`, and never leave two files claiming the same id.

The previous attempt is evidence, not material. An attempt that failed is kept in staging only so the person can see what was rejected.
