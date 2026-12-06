# Illustration and story

What this is for: pictures that carry a narrative — an editorial illustration, a scene with several subjects in it, a comic panel, a sequence of panels — where the difficulty is no longer one image but the same world and the same cast across several. Open it at `SKILL.md` step 1 for the brief, step 3 for the spec, step 6 for the gates, step 8 for the sequence sheet and step 9 for `asset_manifest.py record` — with no `--require-alpha` unless the section below says the file is a cut-out.

The six parts every section below uses: brief fields, prompt recipe, size and grid, background, measured gates, failures and their routing.

## The shared recipe, before any scene

- A one-subject illustration is a `subjects[]` entry with `kind: scene`; `brief` names the subject, the action and the setting, `shape` the composition (where the weight sits and where the frame stays open), `palette` the roles used, `identity_recap` the sentence reused in every related image.
- A recurring cast member — a character, a creature, a repeated object that must be recognisable across panels — gets its own `subjects[]` entry with `kind: scene`: the entry's `brief` and `shape` describe the figure, `palette` its roles, `required_views` the angles it has to work from, and `identity_recap` the sentence every panel reuses verbatim. A panel is a second subject whose `brief` names which of those figures is in it.
- One approved hero first: generate the clearest panel or the character's reference illustration, look at it, have it approved, and make every later image a delta on its recipe (`references/project-art-bible.md`). Never invent a second description of the same character mid-sequence.
- Size is achieved by composing for the panel and cropping to it. A sequence panelled to one cell keeps that cell for every panel, because a page assembled from five different sizes is five different pages.

`references/project-art-bible.md` holds the consistency ladder: locked prompt blocks, a palette plus measured checks, an approved hero, a fixed seed on the local route, a trained model. A story project lives on the first two, and on the third as words wherever the provider reads no reference; that third rung, an approved hero reference, exists only where the provider reads one: pass the hero in `referencedImagePaths` on the ChatGPT subscription, the `openai` wire or an openrouter model with image input, and any other provider refuses the call before sending. `image_generate` also takes `prompt`, `saveDir`, `background`, `outputFormat` and, local only, `seed`/`size`.

So on a route that cannot read a reference the cast is held by words plus measurement, and the honest consequence belongs in the report: such a route redraws a character from its description every call, and a description is weaker than a picture.

## Editorial illustration: one subject

**Brief.** The article's idea in nouns and verbs (what is happening, to whom, where), the placement and ratio, whether the ground is opaque or a cut-out, the tone, and the one metaphor the picture must carry. One subject, one action: an editorial image that explains two ideas explains neither.

**Prompt.** `--asset aster-reading-scene --delta "one reader at a desk, seen from behind, the lamp the only warm light, no text, the right third of the frame empty"`. Name the count of everything ("one reader, one lamp, one chair") because a model asked for "a reading corner" will furnish it.

**Size and grid.** The placement's ratio, generated slightly wider and cropped with the subject off-centre when the copy sits beside it.

**Background.** `opaque` for a full illustration; `native_alpha` or `chroma_key` plus `key_to_alpha.py` when it is dropped onto a page colour (`references/alpha-and-formats.md`).

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/staging/aster-scene_2400x1600.png \
  --expect-size 2400x1600 --max-colors 96
```

Pass: the exact size, no baked checkerboard, the colour count inside the cap. The eye checks, named as eye checks: the metaphor reads in one second at the size it ships, the subject's silhouette is not lost against its background, and the light has one direction.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The image is a mood, not an idea | The brief had adjectives where it needed nouns and verbs: rewrite the delta with the action and the count |
| The subject is lost in its own scenery | `shape` was not used: state where the weight sits and how much of the frame stays empty |
| It reads as a photograph | Restate the render kind and the palette rule from the style lock; regenerate from the baseline |

## A scene with several subjects

**Brief.** Every subject in the frame with its count, where each sits, which one is the focal point, what each is doing, and the spatial rule that keeps them apart ("the cat on the chair, never on the desk"). Each recurring cast member comes from its own subject entry, with its `identity_recap` used verbatim.

**Prompt.** `--asset aster-reading-scene --delta "the reader at the desk and the cat on the chair behind, the reader the focal point, one lamp, no other figures"`. Counts and positions are the whole brief: "several people talking" produces a crowd with no composition.

**Size and grid.** The frame's ratio, with each subject's zone stated in the delta so the crop cannot decapitate one of them.

**Background.** `opaque`. A scene is a place; a transparent scene is a composite waiting to go wrong.

**Measured gates.** The same size and colour gates, plus layered eye checks that no script covers: each subject is identifiable at the shipping size, the focal point is unambiguous, and no two subjects share an outline into one blob. Compare against each cast member's approved reference by eye and say which comparisons were made.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| Two cast members merged into one shape | Their zones overlap: state a separation rule and the light between them |
| A recurring character changed face or outfit | Its `identity_recap` was reworded: copy the approved one byte for byte |
| The frame is crowded | Fewer subjects in the panel, or a wider frame: a scene is not a place to introduce a new cast member |

## Comic panels and a sequence

**Brief.** The panel count, the shared cell size, what changes panel to panel (camera, action, expression), which panel is the establishing one, who is in each panel, and the reading order. A sequence is a design with a rhythm, so the brief says what each panel must show that the previous one did not.

**Prompt.** One call per panel, one delta each, and the same locked blocks: `--asset aster-panel-scene --delta "panel 2 of 3, closer on the reader's hands and the book, the same lamp light from the left, same palette"`. A strip of panels generated in one call is the cheap route and it drifts: the model redraws the cast once per panel with nothing forcing agreement, and the frames cannot be corrected independently afterwards.

**Size and grid.** One cell for the whole sequence, cropped identically; panel gutter and page assembly belong to the project's layout, not to the generated file.

**Background.** `opaque` per panel. Panels with different grounds cannot be assembled into one page.

**Measured gates.**

```bash
python3 "$SKILL/scripts/asset_report.py" art/staging/aster-panel-01.png \
  --expect-size 800x1000 --max-colors 96
python3 "$SKILL/scripts/contact_sheet.py" art/staging/aster-panel-01.png art/staging/aster-panel-02.png art/staging/aster-panel-03.png \
  --out art/staging/aster-sequence.png --cell 200 --columns 3
```

Pass: every panel at the shared cell size and colour cap, and the sequence read in order on one sheet — same cast, same palette, same light, and a change of camera or action between panels rather than a change of world. The eye checks are the sequence's real gate and the report names them as eye checks: the reading order is unambiguous, no panel repeats the previous one, and a character crossing panels keeps its identifying details.

**Failures and their routing.**

| Failure | Fix |
| --- | --- |
| The cast drifts between panels | The per-panel deltas re-described the character: use the approved `identity_recap` verbatim and change only the camera and action |
| Panels do not assemble | Cell sizes differ: regenerate at the shared cell, never rescale a panel into place |
| The sequence reads as one repeated image | Nothing changes but the crop: redesign the panel beats before generating another panel |

## Why a sequence is the weakest case today

A single image survives on the locked blocks. A sequence does not on a route that reads no reference, because panel three has no way of seeing panel one: every call starts from a description, and a description of a face is not a face. That is why the rules above lean so hard on one approved hero, verbatim recaps and identical cells: where the provider reads no reference they are the strongest consistency available, and even there a picture handed to the route would be stronger.

What it needs is the reference-image route: an approved panel or character reference attached to the next call, so the model works from the picture rather than from a description of it — a guide to identity, never a guarantee of it. `referencedImagePaths` is that route, and it exists only where the provider reads it — the ChatGPT subscription, the `openai` wire, an openrouter model with image input; any other provider refuses the call before sending, so a panel generated there rests on words and is never described as continuing the cast. Where the references are read, attach the approved hero and say so in the report; where they are not, a project that needs exact continuity across many panels has one honest option: fewer subjects per panel, one approved hero, and a report that states the tier and the limits rather than promising a consistent cast it cannot guarantee.
