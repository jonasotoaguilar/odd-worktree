# Brand assets: the raster side

What this is for: turning one approved mark into the set of raster files a brand actually ships — mark variations, app-icon and favicon slots, mascot renders, lockups, colour variations — without redrawing the mark per slot. Open it at `SKILL.md` step 1 for the brief, step 3 for the spec, step 6 for the gates and step 8 for the slot export.

This file owns the raster brand work only. A mark that must be exact geometry — equal stroke weight, curves that never wobble, a build that regenerates the file — is not this file: see the last section.

The six parts every section below uses: brief fields, prompt recipe, size and grid, background, measured gates, failures and their routing.

## The shared recipe, before any shape

- The mark is a subject. Give it its own `subjects[]` entry in `art/art-bible.json` with `kind: brand`, a `brief` naming what the mark is in one sentence, `shape` for its geometric language, `palette` for its roles as hex, and an `identity_recap` sentence that is reused verbatim in every call. A mascot is a second subject; a lockup is a third. Do not compose a brand mark from a game environment or from another subject.
- One approved mark is the baseline. Every variation is one delta clause on it (`references/project-art-bible.md`), never a fresh drawing.
- One rule this file owns: **one approved file per visual, and every slot is that file rendered at its slot.** Regenerating a "smaller version" produces a second mark, and two marks with the same name is the failure that costs a rebrand.
- The tool takes no size and no ratio: `size` is local-only and the hosted routes return whatever they return. Reach a slot by cropping the returned square on the mark's centre and letting the destination's own build make the smaller pixel slots, then measure every file at its own slot.
- Transparency is a property of the file, not of the prompt: decide `native_alpha` or `chroma_key` before generating (`references/alpha-and-formats.md`).

## Mark variations

**Brief.** Which subject id, what the variation changes (weight, geometric construction, monogram versus full mark, one-colour versus two-colour), the largest slot it must hold at, and the smallest size it must still read at. Do not accept "a few options" as a brief: a variation has one stated difference and every other decision is the baseline's.

**Prompt.** `--asset aster-mark --delta "one-colour version, the same curve and the same accent dot, ink on transparent, no outline change"`. The delta names the difference and repeats the anchor ("the same curve, the same accent dot") so the model does not redesign the mark while it follows the instruction.

**Size and grid.** Generate the largest slot the set needs — 1024 px square is a reasonable ceiling for a hosted route — with the mark inside the middle with a generous margin, because every smaller slot crops in. Crop to the square on the mark's centre; the exact slot pixels come from the destination's build, and each file is measured at its own slot.

**Background.** `native_alpha` on the subscription or `openai` route with png; otherwise `chroma_key` with the key colour written into the delta and `key_to_alpha.py` afterwards. A mark on a painted white square is not a transparent mark, and it cannot be placed on a dark page.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/brand/aster-mark_1024.png \
  --expect-size 1024x1024 --require-alpha --max-colors 256 --edge-touch forbid --pivot center
python3 "$SKILL/scripts/contact_sheet.py" art/assets/brand/aster-mark_1024.png art/assets/brand/aster-mark_180.png art/assets/brand/aster-mark_32.png art/assets/brand/aster-mark_16.png \
  --out art/staging/aster-mark-slots.png --cell 96 --columns 4
```

Pass: exit 0 on the slot you are shipping, with real transparency, the mark inside the cell, and the colour count within the number you wrote in the spec. `--max-colors` is a drift alarm on a flat mark, not a palette law: anti-aliasing along a curve adds colours legitimately, so set the cap as the palette's own count plus the headroom you accept and keep the number identical across the set. Run the same `--expect-size` on every slot; the contact sheet is the family check — same weight, same curve, same accent, no slot that quietly became a different mark.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Slots do not look like one mark | A slot was regenerated instead of cropped from the approved file: rebuild the slot from the approved baseline |
| Mark touches or is cut by the edge | The margin was too small for the crop: regenerate the largest slot with more space, never crop tighter to pass |
| Transparent request came back opaque | Route without native alpha: switch to `chroma_key` and run `key_to_alpha.py`; a painted white or grey square is not transparency |
| Curves are visibly uneven or stroke weight drifts | Raster is the wrong medium for this mark: see the last section, the geometry belongs in source |
| Colour count over the cap | A gradient or a shadow crept in: name it in the delta and the exclusion list; do not raise the cap mid-set |

## App-icon and favicon sets

**Brief.** The slots and their exact sizes, which the destination's current specification defines — do not copy a list from here, because store and OS slots change. State the plate rule (does the platform draw the rounded square itself?), whether a maskable variant is required, and the smallest slot the mark must still read at, usually 16 or 32 px.

**Prompt.** `--asset aster-app-icons --delta "one icon: the mark centred on the paper colour, the same accent dot, nothing else in the square, no text"`. A maskable variant is its own delta: `--delta "the same icon with the whole mark inside the middle two thirds of the square, flat paper colour to the edges"`.

**Size and grid.** Generate the largest slot once and crop to the square. The maskable and non-maskable variants are the same file only when the mark already sits inside the middle two thirds: an adaptive icon's mask can crop everything outside a centred circle, so a mark that reaches the edge survives the square and disappears under a round mask. Add the 33 % margin to the maskable file, and never bake the rounded corner or the plate into the raster if the platform masks it.

**Background.** Opaque inside the icon's own square — an app icon is a filled tile, not a floating mark — so `background: opaque` for the plate and `native_alpha` only when the destination accepts a transparent icon. Decide once for the set.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/brand/aster-mark_1024.png \
  --expect-size 1024x1024 --require-alpha --max-colors 256 --edge-touch forbid --pivot center
python3 "$SKILL/scripts/asset_report.py" art/assets/brand/aster-mark_16.png \
  --expect-size 16x16 --require-alpha --max-colors 256 --edge-touch forbid --pivot center
python3 "$SKILL/scripts/contact_sheet.py" art/assets/brand/aster-mark_16.png --out art/staging/aster-mark_1x.png --cell 16
```

Pass: every slot at its exact size, the mark inside the cell, and the small-size test — `--cell 16` on a 16 px file renders it 1:1 on a checkerboard, so what you see is what ships. A mark that turns into a blob at 16 px is a design that needs fewer parts, not a smaller drawing: change the delta, not the slot. The maskable variant additionally passes by eye: the whole mark visible inside the middle two thirds.

Drop `--require-alpha` on the slots when the destination wants an opaque plate, and say in the report which of the two the set ships.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The 16 px slot is illegible | Simplify the mark (one delta on the approved baseline) or accept that this slot ships the monogram; never hand-trace a second drawing |
| The mark is cut by a round mask | The maskable margin is missing: regenerate that variant with the middle-two-thirds sentence |
| Slot sizes do not match the destination | Read the destination's current specification; the file is regridded or re-cropped, never scaled by the report's word |
| Rounded corners baked into the raster | Double-masked icon: regenerate the flat square and let the platform round it |

## Mascot renders

**Brief.** Which mascot subject, the poses or expressions needed (`required_views` on the subject), the context it appears in (on paper, on the site background, cut out), and the largest display size. The mascot carries a personality, so the brief states one behaviour per pose rather than an adjective.

**Prompt.** One call per pose: `--asset aster-mascot --delta "waving with the left hand, three-quarter view, whole body, no props, ink on transparent"`. The `identity_recap` is the same bytes every time; a reworded recap is a second mascot (`references/game-assets.md` states why hosted routes drift across independent calls).

**Size and grid.** The largest display size, cropped square or to the ratio the surface needs. A mascot set is not a sprite sheet: each pose is its own file, and the set is judged on a contact sheet rather than aligned to a shared anchor.

**Background.** `native_alpha` when the mascot is placed over a page, `chroma_key` plus `key_to_alpha.py` otherwise. A mascot rendered onto a page-coloured square is unusable on any other background.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/brand/aster-mascot_pose-a.png --expect-size 1024x1024 --require-alpha --max-colors 256 --edge-touch forbid
python3 "$SKILL/scripts/contact_sheet.py" art/assets/brand/aster-mascot_pose-a.png art/assets/brand/aster-mascot_pose-b.png art/assets/brand/aster-mascot_pose-c.png \
  --out art/staging/aster-mascot-poses.png --cell 200 --columns 3
```

Pass: exact size, real alpha, the subject inside the cell, the colour count, and the family check by eye on the contact sheet: same proportions, same line weight, same palette roles, one expression changed per file.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The poses are different characters | The `identity_recap` was reworded or the palette roles changed: one recap, one approved pose first, each later pose a delta on it |
| The mascot is cut at the ankles | The framing is not in the brief: add "whole body, breathing room on all sides" to the delta |
| A pose carries a prop nobody asked for | Add the noun to `locks.exclude` as a bible change; the exclusion list is shared by every asset |

## Lockups

**Brief.** Which mark, which type, the clearance between them, and where the lockup is used. The type is not generated: a wordmark drawn by a model is a picture of letters, and it changes length, spacing and spelling on the next call.

**Prompt.** Generate only what the raster contributes: `--asset aster-mark --delta "the mark alone with clear space equal to the accent dot's diameter on every side"`. The lockup itself is the approved mark file beside type set in the project, which is a code and design decision (the last section).

**Size and grid.** The mark's own slot sizes; the lockup's clearance is measured in the mark's units so it survives at every slot.

**Background.** As the mark's set. A lockup that only works on paper colour is not a lockup.

**Measured gates.** The mark's own slot gates above, plus the eye check that the clear space is present in the shipped file: no script measures design clearance, so the report names it as an eye check and says what it looked at.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The generated wordmark is misspelled or airy | Never trust generated type: set it in the project and place the mark file beside it |
| Clear space disappears at the small slot | Regenerate the mark's small slot from the approved baseline with the clear-space sentence in the delta, or drop the slot |

## Colour variations

**Brief.** Which palette role changes and to what, whether it is a light-on-dark pairing, and where the variation ships. One role per variation, stated as a hex or a role name from the bible.

**Prompt.** `--asset aster-mark --delta "the accent dot in the light role and the curve in the paper role, inverted ground, same shape and weight"`. The shape words are copied from the approved mark's delta and never re-invented.

**Size and grid.** Same slots as the approved mark; a variation that only exists at one size is not a set.

**Background.** As the approved mark. An inverted variation is still transparent, not a filled dark square, unless the destination requires a tile.

**Measured gates.** The slot gates again, with `--max-colors` set from that variation's own palette plus the same headroom, so a variation cannot quietly become a gradient. Compare against the approved mark on one contact sheet: same silhouette, only the colour values moved.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The inverted variant lost the accent | Two roles changed in one delta: one role per iteration |
| Contrast fails where it is placed | Colour is a design decision, not a render one: pick the role pair in the bible and re-measure, do not ask for "more contrast" |

## When the mark is geometry, not a raster

If the brand mark has to be exact — equal stroke weight at any size, curves that never wobble, a monochrome version that reverses cleanly, a favicon drawn to the pixel grid, a mark that a build regenerates from source — then a raster is the wrong deliverable, and no measurement in this file makes it right. Build it as paths in the project with the design skill's logo workflow: geometry, joins, optical corrections and the export matrix are code and design work, and the `SKILL.md` decision gate sends that request there. This skill still owns what surrounds it: the raster tone and texture studies, the mascot, the store and social imagery the mark appears in.
