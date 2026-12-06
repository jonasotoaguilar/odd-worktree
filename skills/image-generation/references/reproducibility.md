# Reproducibility

What this is for: knowing, before you promise anything, whether an asset can be made again exactly, and recording enough with every asset that the next person can try. Open it at `SKILL.md` step 9 when recording, and whenever someone asks "can you make the same one but...", "why did it change?", or "is this the file we approved?".

The rule this file owns: **a recipe is recorded for every asset, and the report names the determinism tier honestly — never "same seed, same image" outside the local route with a fixed seed.**

## Determinism tiers

| Tier | Route | What repeats | What does not |
| --- | --- | --- | --- |
| 1 `local` | an installed local model, in process, with a fixed seed, the same model files, the same size and step count | the image, pixel for pixel | the image, the moment the runtime, the weights, the hardware or the step count changes |
| 2 `gemini` | the `google` route | the prompt and the reference material; a best-effort seed exists behind the provider and this tool does not expose it | the image |
| 3 `subscription` | the `codex` route (the ChatGPT subscription) | the prompt blocks, the palette lock, the approved baseline recipe, and the measured checks | the image: no seed exists, so every call is a fresh sample |
| 3 `openai` | the `openai` images wire | the same as above | the same as above |
| 3 `openrouter` | whatever image model Pi lists for it | the same as above | the same as above |

Tier 2 and tier 3 differ only in what you may say out loud: on tier 2 a variant is "best effort, the provider may or may not honour a seed"; on tier 3 there is no seed at all, so repeatability comes only from the locked prompt blocks, the approved baseline, the measurements, and the reference images where the provider reads them.

## Seeds

- `seed` and `size` are the local route's parameters alone, and there is no step-count parameter: the catalog entry decides that per model. On the subscription or any provider route a seed or a size is ignored, and the answer says so on an `ignored:` line — the call still runs. Never present one as a way to get the last image back on those routes; it was not applied.
- On the local route, omit `seed` only when you do not care which image comes back; the tool then derives one once and reports it on a `seed:` line. Copy that number into the recipe, because it is the only thing that makes the asset repeatable.
- Pass a seed only when reproducing a recorded asset or when the person names one. Never invent a seed for a fresh asset and never change a recorded seed to get a different result: that is a new asset with a new recipe.
- On tier 2 and tier 3 there is no seed to record. The manifest's `seed` stays `null`, and a report that fills it in with a guess is a lie.

## The recorded recipe

One entry per asset in `art/asset-manifest.json`, written only by `asset_manifest.py record`. Fields and what they mean:

| Field | Meaning | Where it comes from |
| --- | --- | --- |
| `id`, `kind` | the asset identity and its kind | `--id`, `--kind` (`character`, `environment`, `prop`, `tile`, `ui`, `effect`, `icon`, `other`, and the subject kinds `brand`, `product`, `icon-family`, `web-surface`, `scene`) |
| `path` | the file the entry describes, as recorded; a relative path is read against the working directory, the project root and the manifest's own directory, in that order | the positional path |
| `sha256`, `width`, `height` | the exact bytes and size that were measured | the file itself, never your notes |
| `alpha` | `mode`, `has_alpha`, `transparent`, `partial`, `opaque`, `fringe_share`, `colors` | measured at record time |
| `bible_version`, `bible_sha256` | the design the asset was made under | read from the bible at record time |
| `status`, `approved_by` | `draft` until approved, then `approved` with the person's name | `approve --by` |
| `recipe.route` | the route, as one of `local`, `gemini`, `google`, `subscription`, `openai`, `openrouter` | `--route` |
| `recipe.provider` | the provider id that route ran on: `codex`, `openai`, `google`, `openrouter` or `local:<id>` | `--provider` |
| `recipe.model` | the model as the route REPORTED it | `--model` |
| `recipe.seed` | the seed, local route only, else `null` | `--seed` |
| `recipe.tier` | the determinism tier | `--tier`, or inferred from `--route` |
| `recipe.size` | the REQUESTED size | `--size`; defaults to the measured size, so pass it when you asked for something else |
| `recipe.steps` | the step count, local route only, else `null` | `--steps` |
| `recipe.prompt`, `prompt_sha256` | the exact prompt text and its hash | `--prompt-file`, the file you wrote at step 4 |
| `recipe.references` | the reference image paths actually attached | `--reference`, repeatable; empty on any route that cannot read one, because such a call is refused |
| `recipe.parent_sha256` | the file this asset was derived from | `--parent` |
| `checks` | `ok`, `problems` and `alpha_required` measured at record time; `alpha_required` is true only when `--require-alpha` was passed, and the transparency rule applies only then | the same measurement `asset_report.py` runs, with `--require-alpha` when the asset is `native_alpha` or `chroma_key` |
| `approved_by` | the person who approved it | `approve --by` |

`--route` takes `local`, `gemini`, `google`, `subscription`, `openai` or `openrouter`. The ChatGPT subscription is recorded as `subscription` with `--provider codex`; the provider id alone is not a route name and would leave the tier empty.

Recording is mechanical, so a few rules make the record honest:

- Record the SHIPPED file: the keyed, regridded, packed one — not the staging generation. `sha256` is what makes the record verifiable later.
- `record` always writes, even when its own measurement failed; read `checks.ok`. A false there means the asset is not approvable, whatever the picture looks like.
- `approve` compares the file's `sha256` and refuses a missing or changed file, but it does not re-measure: re-record (`--force`, or a new id) after any change to the file.
- `--force` replaces the entry of that id. Replacement is deliberate; two files claiming one id is never acceptable.

## Prompt hashing

`art_bible.py prompt --json` returns the composed prompt and its `prompt_sha256`. Write the `prompt` field's exact bytes — no added newline, no heading — to `art/staging/<id>.prompt.txt`, pass that file as `--prompt-file`, and the manifest recomputes the same hash from the same bytes. The check is one command: `sha256sum art/staging/<id>.prompt.txt` must print the reported `prompt_sha256`.

The hash is the identity of the recipe, and it is how you answer three questions without trusting memory:

- **Is this prompt the baseline's?** Compare the hash: equal means the composition is identical, and the difference between two assets is the delta clause plus nothing else.
- **Did the locks move?** A hash that changed while the delta did not means a lock, the concept block or the palette moved, which is a bible change and must show up as a bump.
- **Is the record complete?** A manifest entry whose `recipe.prompt_sha256` does not match its `recipe.prompt` was written by hand or edited afterwards; do not trust it.

Never edit a prompt file after generating: write the next attempt as a new file. A prompt file that no longer matches the image is worse than no record at all.

## Requested versus returned model

The tool reports the model as the route returned it, in the first line of its answer: `image_generate · <model> · <mime> · <bytes>`, so read the model as what precedes the MIME — there is no thinking level in the line, because none is stored or sent. That label is the provider and the model that actually ran, which is not always the one you asked for: the subscription carries a routing model id, a provider may answer with a newer revision of the model, and a route may fall back inside itself before it starts.

So:

- Record `--model` with the value from the tool's answer, never with the value you passed or the value the picker showed.
- If the returned model differs from the stored one, say it in the report; it is a fact about the run, not an error to hide.
- `size` is the same distinction: `recipe.size` is what you asked for, `width` and `height` are what came back. On the subscription and provider routes `size` cannot be requested at all, so the returned size is the record's only size.
- `details.alpha`, `details.background` and `details.outputFormat` in the tool's answer describe the SAVED file; copy them into the report, and keep `asset_report.py`'s verdict as the alpha proof (`references/alpha-and-formats.md`).

## Lineage with `parent_sha256`

`--parent <file>` records the sha256 of the file an asset was derived from. It is a chain, not a tree: each entry names one parent, so following `parent_sha256` backwards reconstructs how the shipped file came to exist.

Use it for every deterministic derivation the tool cannot do itself: the staging generation a keyed asset came from, the raw frame an aligned frame came from, the file a regrid replaced. Record the derivation AND the original, so the chain has both ends; without the parent entry, `parent_sha256` points at a file the manifest does not describe.

`referencedImagePaths` is declared for every provider, because the schema is fixed at registration; supplying it is accepted only where the route reads a reference — the ChatGPT subscription, the `openai` wire, an openrouter model with image input — and refused rather than generated without it anywhere else. Where it is read, an asset can be "an edit of" the file it was given, and `--reference` is what records that. An asset that started as a variant without a reference is a regeneration from a baseline, not a child of the last attempt — its parent, when recorded at all, is the raw file it was derived from, never the attempt you rejected.

## Reproducing, or deliberately regenerating

To try to reproduce a recorded asset:

1. Read its entry: `route`, `provider`, `model`, `seed`, `tier`, `size`, `steps`, `prompt_sha256`, `bible_sha256`.
2. Confirm the design still matches: if `bible_sha256` differs from the current bible, this asset is stale — the design file changed, so the recipe alone may no longer reproduce what the bible now asks for.
3. Compose the prompt again and compare hashes. An unequal hash means the bible moved; stop and say so.
4. Regenerate with the recorded values the route accepts: on the local route the same seed, size, model and step count; elsewhere the same prompt, the same `background` and `outputFormat` and, where the provider reads them, the same reference images — and nothing else, because no seed exists.
5. Measure with the same thresholds, and compare the new file against the recorded one by name: equal `sha256` is a reproduction, anything else is a NEW asset even when it looks the same.

To regenerate deliberately — a bible bump, a rejected asset, a new size:

1. Note why in the report and, for a design change, in `art_bible.py bump --note`.
2. Regenerate from the approved baseline (`references/game-assets.md`), into `art/staging`.
3. Record it with a new id, or replace the old entry with `--force` once the person has seen the difference.
4. Run `asset_manifest.py check` and report what it lists: stale, missing, changed.

## The honesty rule for reports

Every report states, in these terms:

- The tier, by name: `local`, `gemini`, `subscription`, `openai` or `openrouter`.
- What is repeatable: on tier 1, "the same prompt, size, seed, model and step count reproduce this file"; on tier 2, "the prompt and checks repeat, a seed may be honoured by the provider and this tool does not expose it"; on tier 3, "the prompt, the baseline recipe and the checks repeat; the image does not".
- What is missing from the recipe, if anything: no prompt file, no model reported, no seed because the route has none.
- Whether the image attached as a reference actually was one, or whether consistency rested on the locked blocks, the recipe and the checks — it is the latter whenever the provider cannot read a reference, because such a call is refused rather than generated without it.
- Whether the file was re-measured at the shipped size, or only the staging file was.

Never state or imply that a hosted route is seed-deterministic. "It came out the same" after two calls to a tier-3 route is luck plus a stable prompt, and saying so is cheaper than a promise that fails next week.

Sources: the ideas here were distilled from the create-game-assets, imagegen, agent-sprite-forge, spritesheet-expert-skill, layerai, aseprite-automation and scenario-labs skill collections.
