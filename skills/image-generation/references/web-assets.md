# Web and social images

What this is for: the images that sit inside a page or a post — a hero or section background, a social or OG card, an article illustration — where the picture does not stand alone but shares its space with copy that must stay readable. Open it at `SKILL.md` step 1 for the brief, step 3 for the spec, step 6 for the gates, step 8 for the crop and export and step 9 for `asset_manifest.py record` — with no `--require-alpha` unless the section below says the file is a cut-out.

The six parts every section below uses: brief fields, prompt recipe, size and grid, background, measured gates, failures and their routing.

## The shared recipe, before any surface

- Every one of these images is a `subjects[]` entry: `kind: web-surface` for a hero, a section background or a card, and a `brief` that names the copy it must leave room for. An article illustration that carries one character or object is a second subject of the same kind.
- The route takes no size and no ratio, so the ratio is achieved by composing the image with the space the surface needs and cropping to the ratio afterwards. State the ratio in the delta, generate slightly wider than the crop, and crop on the focal point — never on the centre by default.
- The text safe zone is a decision made before generating: name the side or the band the copy occupies (usually the left third of a hero, the lower band of a card) and ask for low detail and low contrast change there. Copy placed on a busy area fails whatever the image looks like.
- Contrast against placed copy is an eye check with the real copy colour, because no script here computes luminance against type. Decide the copy colour first, look at the image at the size it ships, and say in the report which pair you judged.
- The honesty rule this file owns: **a generated hero is not a screenshot.** Never ship or caption a generated image as the product's interface, a real session, real data or a captured screen. When it stands in for one, the report says it is an illustration of the screen, and the page labels it as such.
- Opaque is the mode for a photograph-like or atmospheric surface (`background: opaque`); a cut-out illustration that will sit over a page colour is `native_alpha` or `chroma_key` (`references/alpha-and-formats.md`).

Ratios are durable facts; pixel sizes are not:

| Surface | Ratio | Exact pixels | Note |
| --- | --- | --- | --- |
| Hero, section background | 16:9 | the layout decides | the widest ratio a page band still crops well at every breakpoint |
| Square social card | 1:1 | the destination's current spec | the crop that survives every feed |
| OG card | 1.91:1 | the destination's current spec | rendered by the platform, so its own current specification is the only source |

A platform changes its exact pixel size without asking anyone: read the destination's current specification rather than trusting a number printed here, and write the number you used into the spec and the report.

## Hero and section background

**Brief.** The copy that will sit on it and where, the page's background colour at that band, the ratio and crop, the mood in one sentence, and what must not appear (a face at the crop edge, a hard horizon through the headline, a bright corner under the text).

**Prompt.** `--asset aster-home-hero --delta "empty calm space across the left third for a headline, the light and the subject on the right, no text, no interface"`. Text in a generated image is never the copy: it renders as imitation lettering at the wrong size and cannot be edited, so it is excluded and the real copy is set in the page.

**Size and grid.** 16:9 composed in the prompt, generated wider than the crop, cropped to the ratio and the band the layout needs. The image is one asset per breakpoint only when the crop differs in what it shows, never because the pixels differ.

**Background.** `opaque`. A transparent hole in a hero shows the page colour through it and reads as a missing image.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/web/aster-home_1600x900.png \
  --expect-size 1600x900 --max-colors 64
```

Pass: the exact size, no baked checkerboard, and the colour count inside the cap you set for the surface's weight budget. Then the eye checks, named as eye checks in the report: the focal point sits inside the crop and outside the text safe zone, a mid-tone does not run through the headline band, and the copy colour still separates from every area it covers.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The crop cuts the subject or the focal point | The image was cropped on the centre: re-crop on the focal point, or generate again with the subject held away from the crop edges |
| Copy is unreadable over part of the image | The safe zone was not in the delta, or the copy colour is wrong: fix the delta first, the type colour second, the image last |
| The hero reads as a photograph of a real screen | It is an illustration: relabel it and say so in the report, never let the page imply a capture |
| It looks different at every breakpoint | One crop per layout band; do not generate a second hero per screen width |

## Social and OG card

**Brief.** The destination and its current ratio and pixel size, the headline band, the logo or mark that must appear and where, the plate colour, and the smallest size the card will be seen at in a feed.

**Prompt.** `--asset aster-og-card --delta "the mark in the lower left, a calm band across the upper third for the title, no text, 1.91 by 1, the paper colour as the plate"`. The mark is a placed file in the project, not a re-drawn mark inside the render, unless a brand-assets delta was approved for exactly this use.

**Size and grid.** The ratio goes in the delta, the crop makes it exact, and the destination's specification supplies the pixels. A card that is generated at the feed's thumbnail size loses its detail everywhere else, so generate at the largest size the destination renders.

**Background.** `opaque`, with the plate colour from the palette so a transparent corner never shows the feed's own background.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/web/aster-og_1200x628.png \
  --expect-size 1200x628 --max-colors 64
python3 "$SKILL/scripts/contact_sheet.py" art/assets/web/aster-home_1600x900.png art/assets/web/aster-card_1080x1080.png art/assets/web/aster-og_1200x628.png \
  --out art/staging/aster-web-set.png --cell 240 --columns 3
```

Pass: the exact size and ratio, the colour count, and the set read side by side on the contact sheet so one campaign does not ship three moods. The eye checks: the title band is clear in the crop the platform will actually make, and the mark is inside it rather than under a platform's own overlay.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The platform crops the headline away | The safe zone is not the destination's centre crop: put the band inside it and regenerate |
| The card is unreadable as a thumbnail | Too much detail for the smallest size: fewer elements and one focal point, judged at thumbnail size, not at 1:1 |
| Three cards, three moods | One approved card first, the rest as deltas on it: same palette roles, same lighting direction |

## Article illustration

**Brief.** The article's subject in one sentence, the placement (full width, inline column, floated), the ratio, whether it is opaque or a cut-out over the page, and the tone the piece carries. A metaphor is stated as the objects that carry it, because a model renders nouns, not intentions.

**Prompt.** `--asset aster-article-reading --delta "a single open book seen from above with one lamp beside it, no people, no text, calm, the left column of the frame empty"`. One subject, one light, and an explicit empty area for the column it sits beside.

**Size and grid.** The ratio the column needs, cropped from a wider generation. A floated illustration is a cut-out with transparent ground; a full-width one is opaque.

**Background.** `opaque` for a full-width band, `native_alpha` or `chroma_key` plus `key_to_alpha.py` for a cut-out. A cut-out drawn on a white square is invisible on a white page and wrong on a dark one.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/assets/web/aster-article_1200x800.png \
  --expect-size 1200x800 --max-colors 64
```

Pass: the exact size, and `--require-alpha` when it is a cut-out. The eye checks, named as such: the illustration reads at the column's width before it reads at 1:1, and its light direction matches the page's other images.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| It reads as a stock photograph | The style lock is being ignored: restate the render kind and the palette rule, and regenerate from the baseline |
| The metaphor arrives as a literal scene with the wrong nouns | Name the objects and their count in the delta; a mood word alone is not a brief |
| Cut-out edge shows a white or grey rim | Key tolerance or despill: `key_to_alpha.py --tolerance`, or regenerate on a flatter key (`references/alpha-and-formats.md`) |
