# The project art bible: the design stage

What this is for: turning an idea into the locked decisions every asset of one project is generated from, and holding those decisions in one file so a sprite drawn in week six matches the one drawn in week one. Open it when the project has no `art/art-bible.json`, when a subject, character, environment or style decision enters the project, when something must stay consistent across many images, or when the person asks why two assets look like they came from different projects.

The file is `art/art-bible.json` in the person's project — never in this package. Its schema is `skills/image-generation/assets/art-bible.schema.json` and its starting point `art-bible.template.json`, which is a game example: a project that is not a game replaces its asset-bearing lists with `subjects[]`. Commands and gates live in `SKILL.md`; this file owns what goes INTO each field, the order to decide them in, and when a decision may change.

A document must carry at least one asset-bearing list — `characters`, `environments` or `subjects` — and `art_bible.py validate` refuses one that carries none. The game sections are optional from top to bottom.

## Order of work

Design in this order, and do not start at the end: concept → visual style → the asset-bearing list → the game sections, when there are any → technical contract → locks. Each step constrains the next, and a style decision made after ten assets exist costs ten regenerations.

Which list you start from depends on the project, and nothing else in this file is a prerequisite for it:

| The project | The lists it carries | Sections it skips |
| --- | --- | --- |
| Not a game: a brand, a site, an icon set, a product, an illustration | `subjects[]` | `characters`, `environments`, `architecture`, `animation` |
| A game | `characters[]` and `environments[]` for its cast and its places, `subjects[]` for the objects that are their own subject | none |
| A game whose objects are all composed from their places | `characters[]` and `environments[]` | `subjects` |

The rule behind the order: the closer a decision sits to the surface a person sees every frame (silhouette, palette, scale), the earlier it must be fixed. Everything a model can vary freely (a detail on a belt, a crack in a wall) is left out of the bible on purpose.

## Concept and pillars

Ask: what is this project in one sentence, what genre or category and camera, what three feelings should a finished image produce, which three published works are the closest reference and which one thing is borrowed from each, and what must this project never look like.

Decide: a pitch that fits in one line, a tone in adjectives rather than nouns, three pillars where each is a rule a future asset can fail, and an explicit avoid list — the avoid list becomes half of every prompt's exclusion block, so it must name failure modes ("photorealistic skin", "lens flare"), not genres.

Fields: `concept.pitch`, `concept.genre`, `concept.tone`, `concept.pillars[]`, `concept.reference_works[]`, `concept.avoid[]`.

Example: pitch "a lamplighter climbs a dark tower one lamp at a time"; pillars "climb the light", "readable silhouettes", "two flat tones and one highlight"; avoid "photorealistic textures", "depth of field".

## Visual style definition

Ask: is this pixel art, high-definition raster, painted, or vector-flat (this decides whether a pixel grid exists at all); how many colours does one asset get, and what is each colour FOR; what shapes do the solids make; how thick is the contour; how is light described; how is the scene projected and framed; how large is one logical pixel on screen.

Decide: a palette as named roles with hex values — `ink`, `shadow`, `mid`, `light`, `accent` — because a role survives a hue change and a hex alone does not; a shape language in geometric words ("blocky, chunky, one clear silhouette per subject"); a line weight in pixels; a shading rule that forbids what the render kind cannot do ("two flat tones plus one highlight, no gradients"); one lighting direction; a projection and camera; the pixel grid or target resolution; and the scale unit in engine-neutral words ("1 logical pixel = 4 screen pixels").

Fields: all of `style.*`: `render` (`pixel`, `hd`, `painted`, `vector`), `palette[]` as `{role, hex}`, `shape_language`, `line_weight`, `shading`, `lighting_direction`, `materials[]`, `projection`, `camera`, `pixel_grid`, `target_resolution`, `scale_unit`.

Example: `render: "pixel"`, palette five roles from `#12121C` to `#F2C14E`, `line_weight: "1 px outer contour, no inner contour"`, `lighting_direction: "top-left"`, `target_resolution: "64x64"`.

## Subject design

The `subjects[]` list is the kind-neutral one: it holds a brand's mark, a product, an icon family, a web surface or a scene. It is what a project that is not a game starts from, and it is how a game records an object that carries its own palette and light. `art_bible.py prompt --asset <subject-id>` resolves a subject exactly as it resolves a character: the same eight blocks, the same locks, the same delta discipline.

Ask: what is this thing in one sentence; which of the five kinds is it; which palette roles does it use; what shape does its silhouette or composition make; what is it made of; which views or slots does it ship in; and which one sentence describes it in every future prompt.

Decide each field once, because each one lands somewhere specific in the prompt:

| Field | Required | Where it goes |
| --- | --- | --- |
| `id` | yes | the `--asset` value; the ASSET block reads `<id> (<kind>)` |
| `kind` | yes | one of `brand`, `product`, `icon-family`, `web-surface`, `scene`; the second half of the ASSET line, and the row that sends the work to its reference |
| `brief` | yes | the first sentence of the SUBJECT block: the thing, its parts and its read, in one sentence |
| `shape` | no | appended to SUBJECT as `shape: ...` — the silhouette or the composition rule |
| `materials` | no | appended to SUBJECT as `materials: ...` — what it is made of, in words a render can shade |
| `identity_recap` | no | appended to SUBJECT verbatim after the brief; it is the sentence every later call must reuse, so it is written once and never reworded |
| `required_views` | no | the VIEW block; without it the block reads `single view`, which is the honest default for a raster surface |
| `palette` | no | not in the prompt: the colours come from `style.palette` through the style lock. Keep the subject's roles consistent with the project palette by hand, because no script compares the two |
| `hero_ref` | no | the approved file under `assets/references/`; `validate` warns when it does not exist and `--strict` makes it an error |

Example: `aster-mark`, `kind: "brand"`, brief "the Aster mark: a single page turned into an open curve, one accent dot", shape "one continuous stroke, equal thickness, generous margin", `identity_recap: "the Aster mark"`. The composed prompt then opens with `ASSET / aster-mark (brand)` and its SUBJECT block reads "the Aster mark: a single page turned into an open curve, one accent dot; the Aster mark; shape: one continuous stroke, equal thickness, generous margin".

## The game sections

`characters`, `environments`, `architecture` and `animation` are the game sections, and every one of them is optional. Read them when the project is a game; skip them when it is not, and carry `subjects[]` instead. A game may use both kinds of list: `characters` for the cast, `environments` for the places, `subjects` for the objects that are their own subject rather than a piece of a place.

## Character design

Ask: who is this character in the game's terms (role, first appearance, what the player must recognise at a glance); what is the silhouette when filled black; what are the proportions in heads or tiles; which three details carry identity; which views are needed by the game's camera; and which single sentence describes this character for every future prompt.

Decide: a silhouette description the shape can be tested against, a per-character palette subset of the project palette, `signature_details` as a short list of things that must appear in every view, proportions in a unit the scale unit supports, `required_views` limited to what the game really renders, one `identity_recap` sentence that reads after "The same" and is reused verbatim in every later prompt, and a `hero_ref` path under `assets/references/` once an approved hero exists.

Fields: `characters[]` — `id` (lowercase, dots and dashes), `role`, `silhouette`, `palette[]`, `signature_details[]`, `proportions`, `required_views[]`, `hero_ref` (optional until approved), `identity_recap`.

Example: `lamplighter`, silhouette "short flared cloak, one arm holding a lantern away from the body, round cap", proportions "two heads tall, wide hands, no visible face", `required_views: ["front", "side"]`, recap "the lamplighter: a two-heads-tall figure in a torn blue cloak, holding a brass hook lantern in the right hand".

Two characters that must not be confused at gameplay scale need distinct silhouettes, not distinct colours: colour is the first thing a small sprite loses.

## Environment and architecture design

Ask: what mood and time of day; what is the floor material, the wall material, the accent material; what is the tile size in pixels and how many tiles tall is a person; what scrolls or layers behind the floor; and is the set built from a kit or drawn as one painting.

Decide: one `environments[]` entry per place, with mood, palette subset, lighting, tile size and an ordered layer list from the back of the screen to the front; then an `architecture` block shared by the whole project: styles, materials, the modular kit stated in tile counts, and the scale unit repeated so an architect and a tiler cannot disagree.

Fields: `environments[]` — `id`, `mood`, `palette[]`, `lighting`, `tile_size`, `layers[]`; `architecture` — `styles[]`, `materials[]`, `modular_kit`, `scale_unit`.

Example: `tower-hall` with mood "cold and quiet with one warm lamp in reach", `tile_size: 16`, `layers: ["floor", "wall", "props", "light"]`, and `modular_kit: "16x16 floor, wall and stair tiles with one 8x8 prop grid"`.

Layer order is a design decision, not a rendering detail: it fixes what parallax and depth are allowed to do later, and the order in the bible is the order the engine draws.

## Animation design

Ask: how many directions does the camera need; what actions does the character actually perform; how many frames does each action get; which actions loop and how; at what frame rate; where is the character's anchor; and what distinguishes one action from another in one line of timing.

Decide: `fps`, `directions` (4 or 8), one entry per action with its frame count and its own `loop_policy` (`cycle`, `pingpong`, `oneshot`), the project default `loop_policy`, the anchor (`bottom-center` or `center`) every frame shares, and a timing note that says where the weight is ("1 px step per frame, hold the contact frame for one extra tick").

Fields: `animation.fps`, `animation.directions`, `animation.actions[]` as `{id, frames, loop_policy}`, `animation.loop_policy`, `animation.anchor`, `animation.timing`.

Example: 10 fps, 4 directions, `idle` 4 frames cycling, `walk` 6 frames cycling, `climb` 4 frames cycling, anchor `bottom-center`.

Frame count is a budget, not an ambition: six frames of a walk that reads is worth more than sixteen frames of drift, and every extra frame is another image that must match the baseline.

## Technical contract

Ask: what canvas does one cell have; what format does the engine import; must the background be transparent, keyed or opaque; which key colour can the subject never contain; what naming convention does the importer expect; and where is the pivot for a character and for an environment.

Decide: `canvas` as `WxH`, `format: "png"`, one project `background` mode, the `key_colour` used when the mode is `chroma_key`, a naming pattern with placeholders (`<kind>_<id>_<view>_<action><index>.png`), and both pivots. The mode here is the project's intent: a route without native alpha still generates on the key colour, so the per-asset spec in `SKILL.md` step 3 records what that asset really used, and the manifest's measured alpha is the evidence of what shipped (`references/alpha-and-formats.md`).

Fields: `technical.canvas`, `technical.format`, `technical.background` (`native_alpha`, `chroma_key`, `opaque`), `technical.key_colour`, `technical.naming`, `technical.pivots.character`, `technical.pivots.environment`.

Example: canvas `64x64`, `chroma_key` with `#FF00FF`, naming as above, character pivot `bottom-center`, environment pivot `center`.

## The locks

Ask: what must every image in this project look like, and what must no image in this project ever contain.

Decide: two strings, written once, copied byte for byte into every prompt. `style_lock` is a positive paragraph a model can follow: render kind, grid, shading, lighting, palette rule, and the bans that belong to rendering ("no anti-aliasing, no gradients, no text"). `exclude` is the comma-separated list of things to suppress: photorealism, 3D render, gradients, lens flare, drop shadows, blur, watermark, text, extra limbs, scenery behind the subject.

Fields: `locks.style_lock`, `locks.exclude`.

The locks are the cheapest consistency you have: they are the only part of the prompt that a hosted model is guaranteed to receive unchanged on every call. Changing one word of the style lock is a bible change and bumps the version, because it can move every future asset.

## The consistency ladder

Consistency comes from what you feed the route, in rising order of durability. Climb only as far as the project needs.

| Rung | What holds | Cost | Use when |
| --- | --- | --- | --- |
| Locked prompt blocks | Palette roles, render kind, framing words, the exclusion list | none | always, it is the floor |
| Palette plus measured checks | A house look a script enforces, not a look you promise | none | a set of icons, UI, tiles |
| Approved hero reference | Identity and world | none, but the tool must accept a reference | the tool offers `referencedImagePaths` |
| Local model with a fixed seed and model files | One recipe exactly | slow | the same asset must repeat exactly |
| Trained or fine-tuned model | A house style at scale | high | references stop scaling |

The tool accepts reference images through `referencedImagePaths`, but only the ChatGPT subscription, the `openai` wire and an openrouter model with image input read them; a provider that cannot refuses the call before sending. Where the provider reads them, the hero reference is rung three and the report names the reference paths used. Otherwise consistency rests on the locked blocks, the recorded recipe and the measured checks, and the report says so: never describe a reference image as attached unless the call carried it.

## Baseline-plus-delta

A baseline is one approved asset plus the exact prompt that produced it. Every later image in that family is a regeneration from the baseline with ONE delta clause:

1. Approve the baseline: `art/asset-manifest.json` carries the prompt, its `prompt_sha256` and the tier.
2. Compose the new prompt with the same `--asset <id>` and a single `--delta "<the one change>"`.
3. Change nothing else. Not the seed on the local route, not the locks, not the size.
4. Re-run the same measurements, in the same order, with the same thresholds.
5. If the delta is wrong, discard it and write a different delta — never edit the previous image's prompt into a hybrid.

A change that every asset in the family must carry (a new cloak colour, a new outline rule) is not a delta: run it once as the hero's own change, approve the result as the new hero, then anchor the family to it. The alternative — twenty deltas each carrying the change — produces twenty assets that agree with nothing.

## Versioning: bump, and what happens to older assets

- `version` starts at 1 and only `art_bible.py bump --note "<what changed and why>"` raises it; the command appends to `revisions[]`, which is the design history a person can read.
- Every manifest entry records `bible_version` and `bible_sha256` from the moment it was recorded.
- `asset_manifest.py check` is the drift report: entries whose `bible_sha256` no longer matches are listed as stale, files that disappeared are listed as missing, and files whose bytes changed no longer match their `sha256`.
- A stale asset is not broken, it is older than the decisions. Regenerate it deliberately, or accept it with the reason written down; never let the check stand red and never re-record an old file to silence it.
- Bump for: a palette role change, a lock change, a grid or scale change, a new required view or action. Do not bump for: a new character or environment entry, a new layer list, or a mood tweak no shipped asset depends on.
- Either way the file's bytes changed, so `asset_manifest.py check` lists every entry recorded earlier as stale: it compares the sha256 of the whole bible file, not of the section you touched. That list is the honest report, not a bug — read it with the revision note, decide per asset whether to regenerate or to accept it as it is, and say which in the report. Re-recording an asset (`record --force`) is what refreshes its `bible_sha256`.

## Interview first: a new subject, character or environment

Before the first image of a new subject, character or environment, run the interview, not the generator. Ask the questions in the section above that owns that kind — brief, kind, shape and materials for a subject; silhouette and proportions for a character; mood, materials, tile size and layers for an environment — and put the answers in the bible.

Then the admission gate, which is the only way an asset becomes a reference:

1. The asset exists in `art/staging` and has been looked at.
2. Its measurements pass at the asset's own spec (`asset_report.py`, plus `tile_check.py` or `sheet_tool.py loop-check` where the kind needs it).
3. It moves to `assets/<kind>` as a new file, never over an existing one.
4. `asset_manifest.py record` wrote it FROM that path, and the entry's `checks.ok` is true — a record pointing into staging stops verifying the moment staging is cleaned. An opaque asset records without `--require-alpha`, and its entry says `alpha_required: false`; `SKILL.md` step 9 says so, and the report carries it.
5. The person approved it: `asset_manifest.py approve --id <id> --by <person>`.
6. Only now may it be named as a hero: `hero_ref` set, or used as the reference of another asset.

A draft that failed a check is never a reference, never a `hero_ref`, and never the baseline for the next asset. Reference the last approved thing, not the newest thing.
