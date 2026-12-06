# Icon families

What this is for: a product or UI icon set that has to look like one family at every size — one grid, one optical size, one stroke, one set of states — instead of a folder of icons drawn on separate afternoons. Open it at `SKILL.md` step 1 for the brief, step 3 for the spec, step 6 for the family gates and step 8 for the regrid.

This file is about sets of small interface symbols. A brand's app icon and favicon slots are in `references/brand-assets.md`; game props and item icons are in `references/game-assets.md`.

The six parts every section below uses: brief fields, prompt recipe, size and grid, background, measured gates, failures and their routing.

## The family contract

Decide these once per family, write them into the subject's `brief` and `shape` in `art/art-bible.json`, and repeat them byte for byte in every later call. They are the whole difference between a family and a collection:

| Decision | What it fixes |
| --- | --- |
| Grid | The cell: square, and one canvas for the whole family, for example 24×24 |
| Optical size | How much of the cell the glyph fills: a circle and a square of the same nominal size do not look equal, so the family targets one perceived size, not one bounding box |
| Stroke weight | One weight per cell (for example 2 px on a 24 cell), and whether it is monoline or has modulated width |
| Terminals and corners | Rounded, butt or square caps; one corner radius or none; stated once and never varied for emphasis |
| Construction | Filled or outlined, one colour or two roles, and the light or shading rule (interface icons are usually flat) |
| States | Which states this product really uses: normal, hover, active, selected, disabled, and a destructive role when it exists |

One rule this file owns: **the first approved icon becomes the baseline, and every later icon is a delta of it.** The baseline fixes the cell, the stroke, the optical size and the palette roles; a later icon that re-decides any of them is a second family, and two families in one product is what makes a toolbar look assembled by strangers.

Another: **the family is judged at the size it ships.** A 48 px file that is beautiful and a 16 px render that is a smudge is a failed icon, because the person sees the smudge.

## One icon: the baseline

**Brief.** The glyph's meaning in one noun (arrow, close, search), the cell, the stroke weight and optical-size target from the family contract, the palette roles it may use, and the smallest size it ships at. The first icon should be a simple, frequently used glyph: it is the reference every other icon will be compared against.

**Prompt.** `--asset aster-icons --delta "one monoline arrow glyph, one continuous stroke, round caps, 2 of 24 stroke, the glyph filling two thirds of the square, ink on transparent, no plate"`. An icon is a symbol, not an illustration: name the glyph, its construction and its weight, and exclude detail ("no highlights, no gradients, no texture, no shadow").

**Size and grid.** Generate large and treat the large file as a study: what carries over is the construction and the proportion, not the pixels. The shipped file is at the cell size, cropped to the square with the optical size preserved.

**Background.** `native_alpha` on a route that has it; otherwise `chroma_key` with the key out (`references/alpha-and-formats.md`). A set of icons on a white plate cannot be recoloured by the interface.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" assets/icon/aster_arrow_48.png \
  --expect-size 48x48 --require-alpha --max-colors 16 --edge-touch forbid --pivot center
```

Pass: the exact cell size, real transparency, the glyph inside the cell, the palette count inside the family's cap, and the pivot centred — an icon whose visible box sits off-centre looks wrong next to its siblings. `--max-colors` is the family's palette rule made mechanical, with headroom: anti-aliasing along a stroke adds colours legitimately, so the cap is the family's own role count plus the headroom you accept (16 is a workable cap for a two-role monoline set), and it stays identical across the set.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The glyph is off-centre next to its siblings | The optical size was matched by bounding box, not by eye: set `--pivot center` and regenerate that glyph at the family's target |
| Stroke width differs from the baseline | The construction was re-described: copy the baseline's delta words verbatim and change only the glyph noun |
| The glyph carries shading or a highlight | Add the ban to the delta and `locks.exclude` as a bible change; flat is a design rule, not a per-call wish |
| A shipped file has no alpha | The key-out was skipped or the route cannot do alpha: `key_to_alpha.py`, then re-measure |

## Adding an icon to the family

Every later icon repeats the six parts, with the deltas confined to the glyph:

**Brief.** The new glyph's noun and its meaning in this product, plus the baseline's cell, weight, construction and optical size, unchanged.

**Prompt.** `--asset aster-icons --delta "one monoline close glyph, same stroke, same round caps, same two-thirds optical size as the arrow, ink on transparent"`. Referencing the baseline in words is weaker than referencing it in pixels: on a provider that reads reference images, pass the baseline file in `referencedImagePaths`; on any other the words and the measured gates are the whole consistency mechanism (`references/illustration-and-story.md` says the same for a cast).

**Size and grid.** The baseline's cell, cropped the same way.

**Background.** The baseline's mode, key and tolerance; a mixed set is a set of two families.

**Measured gates.**

```bash
python3 "$SKILL/scripts/contact_sheet.py" assets/icon/aster_arrow_48.png assets/icon/aster_arrow_24.png assets/icon/aster_close_48.png \
  --out art/staging/aster-icon-family.png --cell 96 --columns 3
python3 "$SKILL/scripts/contact_sheet.py" assets/icon/aster_arrow_24.png --out art/staging/aster_arrow_1x.png --cell 24
```

Pass: each icon passes its own `asset_report.py` cell gate, and then the family check on one contact sheet — same stroke, same optical size, same corner and terminal treatment, same roles. The 1x strip is the small-size test: `--cell 24` on a 24 px file renders it at 1:1, and the eye check that no script replaces is **readable at its shipping size** — a glyph that is merely a shape at that size is a failed icon and goes back as a simpler delta, not a bigger drawing.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The set drifts after the sixth icon | Later icons were generated from the previous attempt instead of the baseline: recompose each with the baseline's construction words |
| Two icons have different optical sizes | Compare the 1x strip, not the 96 px cells: the perceived fill is the decision, and the larger preview hides it |
| A glyph is unreadable at 24 px | Fewer elements: one shape and one distinguishing notch, never a smaller version of a detailed drawing |

## States

**Brief.** Which states ship (normal, hover, active, selected, disabled, destructive), what changes in each (one palette role, or the fill rule), and which state is the baseline the others derive from.

**Prompt.** One call per state, one delta each: `--delta "the disabled state of the close glyph, the mid role, same shape and stroke, no accent"`. The shape words are the baseline's, copied; only the role or the fill rule changes.

**Size and grid.** Identical cell and optical size as the baseline: a state that is drawn larger or thinner is a different icon.

**Background.** The set's mode. A state that switches from cut-out to a filled plate changes the icon's footprint in the layout and must be a family decision, not a per-state one.

**Measured gates.** Each state passes the icon gate; the states of one glyph are then judged on one contact sheet for consistency of shape, and the eye check names which pairs must still separate (normal against disabled, selected against active) at the shipping size.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Enabled and disabled look the same | One role moved and the other did not: change the mid role for disabled in the bible, not the prompt wording |
| A state's glyph shifted | Shape was redrawn instead of recoloured: regenerate from the baseline with the role change alone |

## A pixel-grid family

An interface set drawn on a pixel grid — a pixel-art game HUD, a retro tool — needs one more rule: every glyph is snapped to that grid, never blended.

**Brief.** The logical cell (for example 24×24), the palette subset, the family's stroke in logical pixels, and whether alpha is binary. The render kind in the bible is `pixel`, so the grid exists.

**Prompt.** `--delta "one arrow glyph on the 24 px grid, 2 px stroke, ink role only, no anti-aliasing, no shading"`. The model places the silhouette; the grid is a post-process.

**Size and grid.** Generate a study at a size that is an exact multiple of the cell — 768 px for a 24 cell, because the regrid block must divide the source — and regrid with nearest neighbour. A file one pixel off its cell, or one anti-aliased edge, and the family stops being pixel art.

**Background.** Alpha, binarised: a semi-transparent edge is a blended edge, which is exactly what a pixel grid forbids.

**Measured gates.**

```bash
python3 "$SKILL/scripts/pixel_normalize.py" art/staging/aster_arrow-raw.png \
  --out assets/icon/aster_arrow_24p.png --logical-size 24x24 --colors 2 --binary-alpha 128
python3 "$SKILL/scripts/asset_report.py" assets/icon/aster_arrow_24p.png \
  --expect-size 24x24 --require-alpha --max-colors 2 --edge-touch forbid --pivot center
```

Pass: the exact cell, the palette count, zero fringe from the binarised alpha, and — on the 1x strip — every detail at least one whole logical pixel. `--logical-size` must divide the raw file: a raw image that is not a multiple of the cell fails at exit 2, and the fix is the study's size, not the cell.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Fringe or soft edges after normalising | The alpha threshold or the source is wrong: regenerate larger and regrid again; never smooth-filter a pixel icon |
| The stroke is 1 px in one icon and 2 px in another | The regrid block differs: one block for the family, derived from one cell and one raw size |
| `--logical-size` is refused | The study is not a multiple of the cell: regenerate at a divisible size (`pixel_normalize.py` says which size it could not divide) |
