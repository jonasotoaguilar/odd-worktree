# Product and marketing images

What this is for: images of a thing rather than of a world — a product shot or a set of them, a mockup, an ad creative, a store image — where the picture has to be believable enough to be looked at as a product, and honest enough that nobody mistakes it for a photograph of the real one. Open it at `SKILL.md` step 1 for the brief, step 3 for the spec, step 6 for the gates, step 8 for the variation sheet and step 9 for `asset_manifest.py record` — with no `--require-alpha` unless the section below says the file is a cut-out.

The six parts every section below uses: brief fields, prompt recipe, size and grid, background, measured gates, failures and their routing.

## The shared recipe, before any shot

- The product is a `subjects[]` entry with `kind: product`; its `brief` names the object, its form and its finish, `materials` lists what it is made of in words the render can use ("brushed aluminium", "matte black plastic", "frosted glass"), and `identity_recap` is the sentence reused in every shot of it. Two products are two subjects; a product in a room is a third subject of `kind: scene`.
- The variation rule, and it is the same rule as everywhere else in this skill: **one change per iteration.** A client asking for "a few options" gets a baseline plus one delta each — a surface change, then a light change, then a camera change, never all three in one run. Three variables in one image is three images you cannot compare.
- The honesty rule this file owns: **a render is never presented as a photograph of a real product.** A generated shot is a design illustration of a product that may not exist yet. It never carries a caption implying it was photographed, it is never used as evidence of a delivered unit, and in a store or a catalogue it is labelled as a rendering where the destination allows it. The report carries this line: *Generated render, not a photograph of the real product.*
- These surfaces are `opaque` (`background: opaque`). Only a cut-out pack shot is `native_alpha` or `chroma_key`, and then the key-out applies (`references/alpha-and-formats.md`).

Believability is a setup, not a style word. Decide these four before generating, and name them in the prompt:

| Decision | What it prevents |
| --- | --- |
| Light direction | One source, stated in degrees or as "top-left", matching `style.lighting_direction`; two lights with no hierarchy is the fastest way to a render that reads as a diagram |
| Surface | What the object actually stands on, and its material and colour; a floating object in grey void reads as a catalogue cut-out, not a shot |
| Shadow | One contact shadow under the object, in the light's direction, soft at the edge; a missing shadow makes the object look pasted, a shadow with two directions makes it look impossible |
| Camera | A lens-length feeling and a height: "eye level, 50 mm equivalent, no wide-angle distortion"; a wide lens near the object bends straight edges |

## Product shot

**Brief.** The product, the shot's purpose (hero, detail, scale, packaging), the surface and the light from the setup, the framing (full object, crop, three-quarter), and the ratio the destination uses. Add what the object must not gain: a logo it does not have, a port in the wrong place, a colour it is not sold in.

**Prompt.** `--asset aster-desk-lamp --delta "on a pale oak surface, one soft light from the top left, one contact shadow to the right, eye level, no props, no text"`. Materials and surface do the work: "matte black metal" and "pale oak" give the render something to shade, while "premium" gives it nothing.

**Size and grid.** One ratio per placement, generated wider than the crop and cropped on the object. The exact pixels are the destination's; the size gate is what proves the file matches.

**Background.** `opaque` with the surface filling the frame. A pack shot with a transparent ground is a separate file, never the same file with the surface removed.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/staging/aster-desk-lamp_shot.png \
  --expect-size 1440x1080 --max-colors 64
```

Pass: exact size, no baked checkerboard, and the colour count inside the cap for the surface's weight. Then the eye checks, named as eye checks: the object is physically possible — every part attaches to something, nothing floats, no shadow contradicts the light, reflections agree with the light direction and with each other, and the surface meets the object instead of passing through it. No script here tests geometry or lighting; a report that claims it did is wrong.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The object looks pasted on | The contact shadow is missing or in the wrong direction: restate the shadow and the light in one delta |
| Straight edges are bent | The camera is too wide: say "50 mm equivalent, eye level, no distortion" and regenerate |
| A part does not attach to the body | The brief's construction is missing: name the joints ("one seam under the shade, the arm fixed to the base") and regenerate; never retouch it into place and call it generated |
| The product gained a logo or a port | Add the exclusion nouns; a shot is not the place to invent product features |
| It reads as a stock photo of another product | The materials are generic: use the bible's `materials` and the palette roles, and anchor with one distinctive detail from the brief |

## Mockup

**Brief.** Which real surface the image represents (a device, a package, a shop shelf, a page in a book), what is placed on it and at what scale, the ratio, and whether the placed content is real (an approved export) or illustrative.

**Prompt.** Generate the setting, not the content: `--delta "a matte grey device lying on a pale desk, the screen off, one light from the upper left, no interface on the screen"`. Then the project places the real export on the screen with its own compositing step. A generated interface on a generated screen is a picture of an interface, and it ships nothing.

**Size and grid.** The placement's ratio, with the screen or print area kept clear and geometrically plausible: state its corners in the delta ("a rectangular screen with square corners filling three quarters of the face") so the placement has somewhere to land.

**Background.** `opaque` with the setting; a transparent device cut-out only when the project composites it onto its own surface.

**Measured gates.** The shot gate above for the setting file, plus the eye checks after compositing: the placed content is in perspective with the device, its edges do not glow or blur against the screen, and the reflection over it matches the light. There is no script for perspective; say in the report that the composite was judged by eye and by whom.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The placed content sits on the screen like a sticker | Perspective or scale mismatch in the composite: it is a project compositing fix, not a regeneration |
| The generated screen already has an interface on it | The delta asked for one, or the exclusion is missing: regenerate with "screen off, no interface" |
| The device is an impossible object | Same rule as a product shot: name the construction in the brief and regenerate |

## Ad creative and store image

**Brief.** The placement and its current ratio and pixel size, the message in one line (set as real type, not generated), the product or mark that must appear and where, the background plate, and the smallest size the creative is seen at.

**Prompt.** `--asset aster-desk-lamp --delta "the lamp on the right, the left half empty and calm for a headline, 1:1, no text, no logo"`. Creative copy and logos are placed by the project: generated lettering is a drawing of letters, and a generated logo is a second mark (`references/brand-assets.md`).

**Size and grid.** One creative per placement ratio, cropped from a wider generation with the copy zone protected. Store imagery — screenshots, feature graphics — follows the store's current specification for pixels, and the honesty rule applies to it in its strongest form: a generated image of an interface is an illustration, never a screenshot of the app.

**Background.** `opaque`, plate colour from the palette, so the creative does not depend on where it is embedded.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/staging/aster-desk-lamp_shot.png \
  --expect-size 1440x1080 --max-colors 64
python3 "$SKILL/scripts/contact_sheet.py" art/staging/aster-desk-lamp_shot.png art/staging/aster-desk-lamp_shot-b.png art/staging/aster-desk-lamp_shot-c.png \
  --out art/staging/aster-desk-lamp_variations.png --cell 240 --columns 3
```

Pass: each creative at its exact placement size and colour cap, and the variations read side by side on one sheet — one baseline, one change each, so the person can choose a variable rather than a mood. Then the eye checks: the copy zone is clear at the shipping size, and the product in every variation is the same product seen from the same angle.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The variations are unrelated images | More than one change per iteration: rebuild as a baseline plus single deltas |
| A store image implies the app was captured | Relabel it as an illustration and say so in the report; never present a generated interface as a screenshot |
| Text baked into the creative | Exclude text and set the real copy in the project; a generated headline cannot be corrected, translated or re-sized |
| The product changes colour between placements | The palette roles were not repeated: compose every creative from the same subject and the same lock |
