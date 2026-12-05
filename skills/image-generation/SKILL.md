---
name: image-generation
description: "Trigger: generate, draw, make or edit an image or game asset: sprite, character, tile, tileset, background, icon, UI, concept art. Not for SVG/vector/logo geometry, which is code or design work."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "2.0"
---

## Activation Contract

- Use when the person asks for a raster image or a game asset: a sprite, a character, a tile or tileset, a background, an icon, a UI element, a concept or key art, or an edit of one.
- Not for SVG, vector, logo or brand-mark geometry, diagrams, or anything better written as source: that is code or design work, not image generation.
- Every image comes from one tool, `image_generate`. It has no provider and no model parameter: it dispatches through the provider selected in `/image-generation`.
- Not to look at an image you were handed: use `read`.
- The product of the session is an approved asset with a recorded recipe, not a picture.

## Hard Rules

- Look at every image before you show it or measure it. An image you did not open is a guess, not a draft.
- Never claim transparency from the file extension, from the prompt, or from the `alpha` field the tool returns: that field reads the file header only. `scripts/asset_report.py --require-alpha` is the proof (`references/alpha-and-formats.md`).
- One project design file, `art/art-bible.json`, is the source of every prompt. Compose with `scripts/art_bible.py prompt`, never from memory, and never invent a palette, size or lock the bible does not hold.
- Regenerate from the approved baseline, never from the last attempt: the delta clause changes, the baseline does not (`references/project-art-bible.md`).
- One change per iteration. One `--delta` clause per call; never reword the style lock or the exclusion list to rescue a run.
- A failed measurement is a failed asset. "Close enough" is not a verdict; the script's non-zero exit is.
- The provider is not a call option. Never retry, never swap route, never offer a second login: the sentence the tool returns is the whole answer, and `/image-generation` is where a provider changes.
- Report the recipe and the determinism tier of every asset (`references/reproducibility.md`). Never promise "same seed, same image" outside the local route with a fixed seed.
- Drafts go to `art/staging`, approved finals to `art/assets/<kind>`. Never overwrite an approved file; a rejected asset stays in staging as evidence.

## Decision Gates

| Situation | Mode | Start with |
| --- | --- | --- |
| New project, no art bible | Design | `references/project-art-bible.md`, then step 2 |
| Asset in a project that has a bible | Generate | Step 3 |
| Transparency needed: sprite, icon, tile, UI | Generate plus measured alpha | `references/alpha-and-formats.md`, step 3 |
| Animation or a sprite sheet | Generate frames, then pack | `references/game-assets.md` Animation, steps 7 and 8 |
| Tileable ground or a tileset | Generate plus repeat proof | `references/game-assets.md` Tiles, step 6 |
| UI kit or HUD | Generate opaque panels | `references/game-assets.md` UI kits |
| Concept art, key art or a portrait | Generate opaque, no alpha | `references/game-assets.md` Portraits |
| Edit of an existing image | Not available in this build: the tool takes no reference or edit input. Regenerate from the approved baseline with a delta clause | `references/project-art-bible.md` baseline-plus-delta |
| Logo, brand mark, vector, icon geometry | Out of scope for this skill | Write the source, or a design skill |
| The call is refused for no provider or a lost login | Report that sentence unchanged, never substitute a provider | `/image-generation` selects one; the image login is `/login codex-images`, the account login it falls back to is `/login openai-codex` |
| A route cannot do what the spec needs: alpha, format, seed, steps | Change the spec or the route, never the wording | `references/alpha-and-formats.md`, `references/reproducibility.md` |

## Execution Steps

Commands are written `python3 "$SKILL/scripts/<name>.py"`. Set `SKILL` once to this skill's directory — the installed skill folder, or `skills/image-generation` in this package — and run everything from the project root, because the scripts default to `art/art-bible.json` and `art/asset-manifest.json` under the working directory. Each script exits 0 when it passes, 1 when a check fails, 2 on a usage mistake or a missing file, and 4 when it ran but published nothing. Read the sentence it prints, and never add `--force` to make a failure disappear.

1. **Intake.** Gate: activation. Name the asset in the person's words, its kind (`character`, `environment`, `prop`, `tile`, `ui`, `effect`, `icon`) and the game it is for. Ask at most five questions in one message, and only ones whose answer changes the art: target size or engine constraint, view or camera, palette when the project has none, whether it needs transparency, and whether it is a new design or a variant. More than five unknowns: state your assumptions in one list and continue.
2. **The bible gate.** Gate: a validated design file. `python3 "$SKILL/scripts/art_bible.py validate"`; exit 1 means fix the design file, not the prompt, and a `hero_ref` warning becomes an error with `--strict`. No bible: propose the design from `references/project-art-bible.md`, create the file with `art_bible.py init` and write it only after the person approves. A design change is `art_bible.py bump --note "<what changed and why>"`, with the person's approval, never an edit made to fit an image you already have.
3. **The asset spec.** Gate: a spec written down before anything is generated. Decide in this order: kind, final logical size in pixels, view, and the background mode `native_alpha` | `chroma_key` | `opaque`. The mode comes from the route's alpha capability and is decided BEFORE generating: a route without native alpha is generated on the key colour, so its mode is `chroma_key` (`references/alpha-and-formats.md`).
4. **Compose the prompt.** `python3 "$SKILL/scripts/art_bible.py prompt --asset <id> --delta "<one clause>" --json`, then write the `prompt` field's exact bytes, and nothing else, to `art/staging/<id>.prompt.txt`. `sha256sum art/staging/<id>.prompt.txt` must print the `prompt_sha256` the command reported: a different digest means the file gained or lost a byte, usually a trailing newline. The bible holds character and environment entries only: a prop, tile, icon, UI element or effect is composed from its hosting environment id with a delta clause that names the object (`references/game-assets.md`).
5. **One hero first.** Gate: a composed prompt whose hash matches its file. Call `image_generate` with that prompt verbatim and `saveDir: "art/staging"`, with `background` and `outputFormat` only as the route allows. One call, one result; do not pad a run with takes you have not looked at.
6. **Look, then measure.** Open the file. Then `python3 "$SKILL/scripts/asset_report.py" art/staging/<file> --expect-size <WxH> --edge-touch forbid --pivot bottom-center`, adding `--require-alpha` when the asset needs transparency and `--max-colors <N>` when the palette is fixed. Add the kind's own proof: `tile_check.py` for a tile, `sheet_tool.py loop-check` for a cycle, `contact_sheet.py` for a set.
7. **The refine loop.** Write the rubric first: pass/fail lines a viewer can check ("silhouette readable at 32 px", "no magenta pixels on the cloak"). At most three rounds; each round changes one delta clause, regenerates from the approved baseline and re-runs the same measurements. Route each failure to its own fix (`references/game-assets.md`). A line that fails twice under different fixes means the approach is wrong, not the wording: stop, change the approach or report.
8. **Finish.** Key out when the mode is `chroma_key` (`key_to_alpha.py`), regrid and quantise (`pixel_normalize.py`), cut, align and pack (`sheet_tool.py slice|align|pack`), preview the set (`contact_sheet.py`). Every step writes a new file; the raw generation stays in staging.
9. **Record, then approve.** `python3 "$SKILL/scripts/asset_manifest.py" record` with the path, `--id`, `--kind`, the route, provider, the model as returned, seed, tier, size, prompt file and parent. Read `checks.ok`: false means the asset is not approvable. `asset_manifest.py approve --id <id> --by <person>` only on the person's say-so, then `asset_manifest.py check` for assets made under an older bible.
10. **Report.** Gate: every measurement above has a verdict, run or explicitly skipped. The Output Contract below.

## Output Contract

- The absolute path of every file handed over, and whether it is a draft in `art/staging` or an approved final in `art/assets/<kind>`.
- The `prompt_sha256` of the prompt used and the prompt file it was written to.
- The route, the model as the tool reported it, and the determinism tier.
- The alpha verdict and the script that produced it, never a claim about the prompt or the extension.
- The checks run, and each check skipped with the reason it was skipped.
- The open risks: drift you can see, a rubric line that failed twice, an asset recorded under an older bible version.
- One next step.

## References

- `references/project-art-bible.md` — the design stage: idea to locked decisions, what each field of `art/art-bible.json` holds, the consistency ladder, version bumps and stale assets.
- `references/game-assets.md` — generating each kind: brief fields, prompt blocks, size and grid, background, measured gates, typical failures and their fixes.
- `references/alpha-and-formats.md` — transparency and formats: route capability, key colour, key-out, halos, file formats and the verification commands.
- `references/reproducibility.md` — determinism tiers, the recorded recipe, prompt hashing, seeds, lineage, and how to reproduce or deliberately regenerate an asset.

Scripts, each Pillow-only and each with `--json`:

- `art_bible.py` — `init`, `validate`, `prompt`, `bump`: create, check, compose from and version the design file. Steps 2 and 4.
- `asset_report.py` — measure one image: exact size, real alpha, fringe share, bounding box, occupancy, edge contact, colour count, baked checkerboard. Step 6.
- `key_to_alpha.py` — flat key colour to real alpha with despill and a residue refusal. Step 8.
- `pixel_normalize.py` — nearest-neighbour regrid, palette quantise, binary alpha. Step 8.
- `sheet_tool.py` — `slice`, `align`, `pack`, `loop-check`: frames, one shared anchor, the sheet and its `.sheet.json`, the seam proof. Steps 6 and 8.
- `tile_check.py` — the 3x3 repeat proof and the opposite-edge difference. Step 6.
- `contact_sheet.py` — labelled preview over a checkerboard, which makes a baked checkerboard tell itself apart. Steps 6 and 8.
- `asset_manifest.py` — `record`, `check`, `approve`: the sidecar recipe, staleness, approval. Step 9.
