---
name: image-generation
description: "Trigger: make a raster image: a brand mark or app icon, favicon set, web hero, social or OG card, product shot, illustration, comic panel, or a game or pixel-art asset. Not vector or logo geometry."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "2.2"
---

## Activation Contract

- Use when the person asks for a raster image of any kind: a brand mark, an app icon or favicon set, a web hero, a section background, a social or OG card, a product shot, a mockup, an ad or store image, an illustration, a comic panel or sequence, or a game asset (sprite, tile, environment, UI kit, effect, portrait).
- Every image comes from one tool, `image_generate`. It has no provider and no model parameter: it dispatches through the provider selected in `/image-generation`.
- Not for geometry that belongs in source: a mark, icon or favicon built from paths, a diagram, a layout. That is code plus the design skill's logo workflow, not image generation; this skill owns the raster side of a brand (`references/brand-assets.md`).
- Not to look at an image you were handed: use `read`. The product of the session is an approved file with a recorded recipe, not a picture.

## Hard Rules

- Look at every image before you show it or measure it. An image you did not open is a guess, not a draft.
- Never claim transparency from the extension, the prompt, or the `alpha` field the tool returns: that field reads the header only. `scripts/asset_report.py --require-alpha` is the proof (`references/alpha-and-formats.md`).
- One project design file, `art/art-bible.json`, is the source of every prompt: compose with `scripts/art_bible.py prompt`, never from memory, and never invent a palette, a size or a lock the bible does not hold (`references/project-art-bible.md`).
- Regenerate from the approved baseline, never from the last attempt; one change per iteration; a failed measurement is a failed asset and the script's non-zero exit is the verdict. Drafts go to `art/staging`, finals to `assets/<kind>`, and an approved file is never overwritten.
- The project layout is two folders, and `art/` holds no final raster. `art/` holds only what is transversal to art: `art/staging/` and the two generated documents `art/art-bible.json` and `art/asset-manifest.json`. Every final raster — an approved hero reference included — lives at the repository root under `assets/<kind>` (`assets/brand/`, `assets/icon/`, `assets/references/`, …), never inside `art/`, because `assets/` is the folder repositories already have. `art/staging/` is never versioned: each script that writes into `art/` creates that folder and appends the `art/staging/` line to the repository's `.gitignore` when git does not already ignore it, and it asks git for the repository root, so the primary checkout and a worktree of it follow the same rule. A `.gitignore` line that excepts a file inside the folder (`!art/staging/hero.png`) is the person's own decision: nothing is appended over it, because the directory rule would re-ignore the file they excepted. A negation of the folder itself (`!art/staging/`) is not such an exception — it cancels the rule and protects nothing.
- The order the rule suggests: `image_generate` ensures the ignore rule when it saves into the repository's own `art/staging`, and `scripts/art_bible.py init` (or `bump`) and `scripts/asset_manifest.py record` (or `approve`) ensure it too, so running one of them before the first draft goes into `art/staging` keeps the folder out of `git status` from the start — the tidier order, never a condition any of them leaves you to meet. A rule that names one file or one extension is no protection: the folder is covered when git ignores a draft at its root and another a level deeper, in more than one format, which is what the tool and the scripts check.
- The provider is not a call option: never retry, never swap route, never offer a second login. `/image-generation` is where a provider changes.
- `seed` and `size` are optional and a local model alone applies them; there is no step-count parameter, because the model's catalog entry decides it. Passing them to a route that cannot apply them does not fail — the call runs and the answer carries an `ignored:` line — but an asset whose seed was ignored has no reproducible recipe, so record the tier honestly (`references/reproducibility.md`).

## Decision Gates

| The request | Mode | Start with |
| --- | --- | --- |
| Brand raster work: mark variations, app-icon or favicon set, mascot, lockup, colour variations | Generate the largest slot, export and measure each slot, run the small-size test | `references/brand-assets.md` |
| Web hero, section background, social or OG card, article illustration | Generate, crop to the ratio, check contrast and the safe zone | `references/web-assets.md` |
| Product or UI icon set | One grid and one optical size per family, one baseline icon | `references/icon-families.md` |
| Product shot, mockup, ad creative, store imagery | Generate on a believable set, one change per variation | `references/product-and-marketing.md` |
| Editorial illustration, scene with several subjects, comic panels, a sequence | Generate per panel; hold the cast with locked blocks | `references/illustration-and-story.md` |
| Game asset: sprite, animation, tile, environment, UI kit, effect, portrait | Generate per kind, measured alpha and grid | `references/game-assets.md` |
| Transparency, an exact format or a parseable size is required | Decide the mode before generating | `references/alpha-and-formats.md` |
| Edit of an existing image, or a new image made from a reference | Pass the file in `referencedImagePaths` (up to five). Only the ChatGPT subscription, the `openai` wire and an openrouter model with image input read it; any other provider refuses before sending, so nothing is spent. Then regenerate from the approved baseline with a delta clause as usual | `references/project-art-bible.md` |
| A mark or icon built from paths, a vector logo, a diagram | Out of scope for this skill: write the source in code with the design skill's logo workflow | The project's design work, not this tool |
| Reproduce an asset, or a seed | Read the tier before promising anything | `references/reproducibility.md` |
| The call is refused for no provider or a lost login | Report that sentence unchanged, never substitute a provider | `/image-generation` selects one; the image login is `/login codex-images`, the account login it falls back to is `/login openai-codex` |

## Execution Steps

Commands are written `python3 "$SKILL/scripts/<name>.py"`. Set `SKILL` once to this skill's directory — the installed skill folder, or `skills/image-generation` in this package — and run everything from the project root, because the scripts default to `art/art-bible.json` and `art/asset-manifest.json` under the working directory. Each script exits 0 when it passes, 1 when a check fails, 2 on a usage mistake or a missing file, and 4 when it ran but published nothing. Read the sentence it prints, and never add `--force` to make a failure disappear.

1. **Intake.** Gate: activation, and a kind named from the Decision Gates table. Open the reference that row names and take its brief fields: those are the questions worth asking — at most five, in one message, and only ones whose answer changes the art. More than five unknowns: state your assumptions in one list and continue.
2. **The bible gate.** Gate: a validated design file. `python3 "$SKILL/scripts/art_bible.py" validate --strict`; exit 1 means fix the design file, not the prompt. No bible: propose the design from `references/project-art-bible.md`, create the file with `art_bible.py init`, and write it only after the person approves. A design change is `art_bible.py bump --note "<what changed and why>"`, with the person's approval, never an edit made to fit an image you already have.
3. **The spec.** Gate: a spec written down before anything is generated. Decide in this order: the asset id in the bible, the final size or ratio and how it will be reached (regridded, cropped, or composed with the space the surface needs — the kind's reference says which), the view, and the background mode `native_alpha` | `chroma_key` | `opaque`. The mode comes from the route's alpha capability and is decided BEFORE generating (`references/alpha-and-formats.md`).
4. **Compose the prompt.** Gate: a prompt file whose bytes hash to the reported digest. `python3 "$SKILL/scripts/art_bible.py" prompt --asset <id> --delta "<one clause>" --json`, then write the `prompt` field's exact bytes, and nothing else, to `art/staging/<id>.prompt.txt`; `sha256sum art/staging/<id>.prompt.txt` must print the reported `prompt_sha256`, and a different digest means the file gained or lost a byte, usually a trailing newline. An object that is its own subject gets its own `subjects[]` entry; only a game prop whose palette and light belong to a place is composed from that environment's id (`references/game-assets.md`).
5. **One first.** Gate: that prompt sent verbatim, once. Call `image_generate` with it and `saveDir: "art/staging"`, with `background` and `outputFormat` only as the route allows. One call, one result; do not pad a run with takes you have not looked at. The kind's reference says what this first image must prove before you produce the rest of the set.
6. **Look, then measure.** Gate: the kind's measurements run on the saved file. Open it. Then `python3 "$SKILL/scripts/asset_report.py" art/staging/<file> --expect-size <WxH>`, adding `--require-alpha`, `--max-colors <N>`, `--edge-touch` and `--pivot` as the kind's reference lists them. Add the kind's own proof — the reference names it: a repeat proof, a seam check, a contact sheet, a 1x strip. A gate the reference leaves to the eye is reported as an eye check.
7. **The refine loop.** Gate: a written rubric. Write it first: pass/fail lines a viewer can check ("the mark still reads at 16 px", "no key colour on the edge"). At most three rounds; each round changes one delta clause, regenerates from the approved baseline and re-runs the same measurements. Route each failure with the table in the kind's reference. A line that fails twice under different fixes means the approach is wrong, not the wording: stop, change the approach or report.
8. **Finish the way its reference says.** Gate: its finishing commands run, or its statement that the image is done as generated. The kind's reference names its finishing commands or states that the image is done as generated; the key-out, regrid, sheet, tile proof and slot export belong to the kinds that need them and to no other kind. Every step writes a new file; the raw generation stays in staging.
9. **Record, then approve.** Gate: a manifest entry whose `checks.ok` you have read and reported. `python3 "$SKILL/scripts/asset_manifest.py" record <file> --id <id> --kind <kind>` with the route, provider, the model as returned, seed, tier, size, prompt file and parent. Add `--require-alpha` exactly when the asset's background mode is `native_alpha` or `chroma_key`; an opaque kind records without it, and its entry says `alpha_required: false` so nobody reads a missing alpha verdict as a pass. Read `checks.ok`: false means the asset is not approvable. Then `asset_manifest.py approve --id <id> --by <person>` only on the person's say-so, and `asset_manifest.py check`.
10. **Report.** Gate: every measurement above has a verdict, run or explicitly skipped. The Output Contract below.

## Output Contract

- The absolute path of every file handed over, and whether it is a draft in `art/staging` or an approved final in `assets/<kind>`.
- The size or ratio shipped and how it was reached: regridded, cropped, or composed for the surface.
- The `prompt_sha256` of the prompt used, the prompt file it was written to, the route, the model as the tool reported it, and the determinism tier.
- The alpha verdict and the script that produced it, never a claim about the prompt or the extension.
- Every check run with its verdict, every check skipped with its reason, and the honesty line the kind's reference requires in its own words.
- The open risks — drift you can see, a rubric line that failed twice, an asset recorded under an older bible version — and one next step.

## References

- `references/project-art-bible.md` — the design stage: `subjects[]`, the game sections, what each field holds, the order to decide them in, version bumps and stale assets.
- `references/alpha-and-formats.md` — transparency and formats: route capability, key colour, key-out, halos, file formats and the verification commands.
- `references/reproducibility.md` — determinism tiers, the recorded recipe, prompt hashing, seeds, lineage, and how to reproduce an asset.
- `references/game-assets.md` — the game kinds: character, animation, prop, tile, environment, UI kit, effect, portrait.
- `references/brand-assets.md` — raster brand work: mark variations, app-icon and favicon sets, mascot and lockup renders, colour variations, and where a mark must become paths.
- `references/web-assets.md` — hero and section backgrounds, social and OG cards, article illustration: ratios, the text safe zone, contrast.
- `references/icon-families.md` — product and UI icon sets: one grid and optical size, stroke and terminals, states, the family test.
- `references/product-and-marketing.md` — product shots, mockups, ad creatives, store imagery, and the setup that makes a shot believable.
- `references/illustration-and-story.md` — editorial illustration, scenes with several subjects, comic panels and sequences, and the cast-consistency route.

Scripts, each Pillow-only and each with `--json`:

- `art_bible.py` — `init`, `validate`, `prompt`, `bump`: create, check, compose from and version the design file. Steps 2 and 4.
- `asset_report.py` — measure one image: exact size, real alpha, fringe share, bounding box, occupancy, edge contact, colour count, baked checkerboard. Step 6.
- `contact_sheet.py` — labelled preview over a checkerboard, which makes a baked checkerboard tell itself apart; also the 1x strip that judges an optical size. Step 6.
- `key_to_alpha.py` — flat key colour to real alpha with despill and a residue refusal. Step 8, for the kinds whose reference keys out.
- `pixel_normalize.py` — nearest-neighbour regrid, palette quantise, binary alpha. Step 8, for the pixel kinds.
- `sheet_tool.py` — `slice`, `align`, `pack`, `loop-check`: frames, one shared anchor, the sheet and its `.sheet.json`, the seam proof. `references/game-assets.md`.
- `tile_check.py` — the 3x3 repeat proof and the opposite-edge difference. `references/game-assets.md`.
- `asset_manifest.py` — `record`, `check`, `approve`: the sidecar recipe, staleness, approval. Step 9.
