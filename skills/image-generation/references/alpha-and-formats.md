# Transparency and file formats

What this is for: getting a real transparent background out of a route that may not be able to make one, and knowing which file format to ship. Open it at `SKILL.md` step 3 to decide the background mode before generating, at step 6 to verify, and at step 8 to key out a chroma-key image.

This file owns one rule that every other file defers to: **transparency is a measured property of the saved file, never a property of its name, its prompt or a header.** Extension, prompt wording and the tool's `alpha` field prove nothing on their own.

## Why the extension proves nothing

A file called `.png` can hold an opaque RGB image, a fully opaque alpha channel, or a checkerboard the model painted where a transparent background was asked for. The name records the container, not the pixels.

The same is true of the prompt. "transparent background, isolated on transparent" is a request, and a model that cannot produce alpha answers it by painting an imitation of a transparency checkerboard. A painted checkerboard is opaque pixels in two greys; it survives every conversion and it fails in the engine by showing a grey grid around the sprite.

The tool's `alpha` field is a third near-miss: it reads the SAVED file's header, because a header is all it can read. It answers `present` (png colour type 4 or 6, or a `tRNS` chunk; webp `VP8X` alpha flag or `VP8L` alpha bit), `absent` (jpeg always, or no alpha chunk), or `unverified` (a header it cannot classify). `present` means a channel exists — it never means one pixel is transparent. The tool says so itself; treat `present` as permission to run the measurement, not as the measurement.

**The only proof is the script**, on the shipped file:

```bash
python3 "$SKILL/scripts/asset_report.py" <file> --require-alpha
```

It passes only when the file has an alpha channel AND at least one fully transparent pixel, and it separately reports a baked checkerboard. Exit 0 passes; exit 1 fails; the `problems` list names which of the two it was.

## Per-route capability

The tool dispatches through the provider `/image-generation` selected. What each route can do with `background` and `outputFormat` is not negotiable per call and not improved by asking again:

| Provider (as selected in `/image-generation`) | Native alpha | Chooses format | Formats it really returns | `background: transparent` | Determinism tier |
| --- | --- | --- | --- | --- | --- |
| `codex` — the ChatGPT subscription | yes | yes | png, webp, jpeg | dispatched with png or webp | `subscription` |
| `openai` — the images wire | yes | yes | png, webp, jpeg | dispatched with png or webp | `openai` |
| `google` | no | no | png | refused before anything is sent | `gemini` |
| `openrouter` | no | no | png | refused before anything is sent | `openrouter` |
| `local:<id>` — in-process runtime | no | no | png | refused before anything is sent | `local` |

Two consequences to state in the report rather than work around:

- On `google`, `openrouter` and a local model, a transparency request is refused with one fixed sentence naming the remedy: generate on a flat key colour with `background` omitted and run `scripts/key_to_alpha.py`. Nothing is sent and no route is swapped.
- `transparent` with `jpeg` is refused everywhere, because jpeg has no alpha channel at all. `opaque` and `auto` are accepted on every route; a route whose wire has no such option is simply not sent one.

## The three ways to a real alpha

### 1. Native request

On the subscription or the `openai` route: pass `background: transparent` and `outputFormat: png` (or `webp`). Then still run `asset_report.py --require-alpha` — a native alpha channel can come back fully opaque, and a route with the capability is not a guarantee about the render.

### 2. Flat key colour, then key out

The route for every other case: generate on a flat, saturated colour that appears nowhere on the subject, then convert that colour to real alpha.

```bash
# generate with background omitted (never `transparent`), the key colour named in the prompt
python3 "$SKILL/scripts/key_to_alpha.py" art/staging/<file>.png \
  --out art/assets/character/<id>_front.png --key '#FF00FF' --tolerance 40 --max-residue 0
python3 "$SKILL/scripts/asset_report.py" art/assets/character/<id>_front.png --require-alpha --expect-size 32x32
```

`key_to_alpha.py` makes every pixel within `--tolerance` (RGB distance, default 40) of the key fully transparent, despills the soft pixels that touched it, and refuses to publish while any visible key-coloured pixel remains: over `--max-residue` (default 0) it exits 4, prints how many pixels remain and writes nothing. That refusal is the honest part — a sprite with magenta specks in it is not done.

The keyed output is a new file. The staging original is kept, because keying is lossy and a different tolerance may be needed.

### 3. Matte removal by a segmentation model

For a subject already rendered on a busy or photographic background, where no flat key exists: remove the background with a background-removal package the person installs in their own Python environment (`rembg` and comparable ONNX segmentation tools exist; this package ships none of them and runs none automatically). The step is external, opt-in, and named in the report as an external step. Its output is then verified exactly like any other file: `asset_report.py --require-alpha`, and the fringe share tells you how clean the matte is.

Never install a package, download weights or run a model on the person's machine without their explicit approval for that step.

## Choosing the key colour

Default `#FF00FF` (magenta). Switch when the subject or its palette is magenta, pink, purple or violet, because a key colour that is also a subject colour eats the subject:

| Subject or palette | Key |
| --- | --- |
| default, no magenta or pink | `#FF00FF` |
| magenta, pink, purple, violet | `#00FF00` (green) |
| green foliage, green clothing | `#0000FF` (blue) |
| green and blue both present | `#FF00FF` and remove magenta from the palette, or use matte removal instead |

The key colour is a project decision — `technical.key_colour` in `art/art-bible.json` — so every asset of a set is keyed the same way. Write it in the prompt and keep it out of the palette roles.

## The key-ban sentence

The key colour must not appear on the subject, and the background must be one flat colour with nothing on it. Say both, in the DELTA or the exclusion list, in these words:

> flat solid #FF00FF background, no shadow on the background, no gradient, and no #FF00FF anywhere on the subject

Three parts, each doing a job: *flat solid* forbids a gradient or texture behind the subject, *no shadow on the background* prevents the soft grey puddle that keying turns into a halo, and *no key colour on the subject* protects any accent that would otherwise be keyed out. When the subject legitimately contains the key colour, change the key, not the sentence.

## Halos, fringes and despill

- **Halo**: a light rim where the subject met the background, left behind because the key was removed but its blend was not. `key_to_alpha.py` despills the soft pixels it keys; a visible rim after that means the subject was rendered with a soft shadow on the background — regenerate with the key-ban sentence.
- **Fringe share**: the percentage of visible pixels that are neither fully transparent nor fully opaque. `asset_report.py` prints it. A pixel-art asset wants it near zero; reach for `pixel_normalize.py --binary-alpha 128` and re-measure rather than accept a soft edge the engine will blend with the background.
- **Premultiplied alpha and edge bleed**: an engine that filters a sprite with straight (non-premultiplied) alpha pulls colour from the transparent pixels into the edge, which shows as a dark or coloured outline. Two engine-neutral defences, both are file-level: keep transparent pixels' RGB equal to the nearest opaque colour (bleed) rather than black, and keep the asset at its logical size so the engine filters it with nearest-neighbour. Whether alpha is premultiplied at import is the engine's setting, not something a generated file can guarantee; say it in the handoff.
- **Baked checkerboard**: two alternating grey fills at full alpha, painted where transparency was asked for. `asset_report.py` reports it as `baked checkerboard: N px blocks of #X and #Y cover D% of the image`. Keying it out is unreliable: regenerate on a key colour with `background` omitted.

## Formats

| Format | Use it for | Never use it for | What the tool does |
| --- | --- | --- | --- |
| `png` | every sprite, tile, icon, UI element, sheet and anything with alpha | nothing — it is the default and the only format the local, `google` and `openrouter` routes can produce | the default; extension `.png`, MIME `image/png` |
| `webp` | large opaque backgrounds and key art, at lossless settings | pixel-art sprites, unless the pipeline is verified lossless end to end | only on the subscription and `openai` routes; asking elsewhere is refused |
| `jpeg` | opaque backgrounds, concept art, portraits | any asset with transparency, ever | refused with `background: transparent` |

Formats that are refused are refused before anything is sent, with one sentence naming what the route does return. Nothing is converted and no encoder is added: if the bytes are not the format the call asked for, the call is refused rather than relabelled — which is why the saved file's extension and MIME are trustworthy, and why the alpha header read means something.

## Size, grid and filtering, engine-neutral

- **Power of two** is an atlas requirement, not an art requirement. If the engine or the atlas tool needs it, make the sheet's total size a power of two rather than padding every frame to one.
- **Exact cell sizes** matter more than any canonical size: every frame of an action on one canvas, every icon in one set on one cell. `asset_report.py --expect-size` is the check.
- **Nearest-neighbour everywhere**: regridding, previewing and scaling up. A smooth filter is what turns pixel art into a blurred photograph of pixel art, and it is irreversible.
- **Filtering at import** is the engine's setting and the asset cannot force it. State the intended filter in the handoff (`nearest` for pixel art, linear for painted work) instead of assuming it.
- **Logical pixel scale**: with a scale unit like "1 logical pixel = 4 screen pixels", ship the logical-size file and let the engine scale it, rather than shipping a 4x file that blurs when the engine scales it again.

## Verification, and what each failure means

```bash
python3 "$SKILL/scripts/asset_report.py" <file> --require-alpha --expect-size 32x32 --max-colors 16
```

| The script says | What it means | Fix |
| --- | --- | --- |
| `no alpha channel; a painted checkerboard or a missing key-out is not transparency` | the file has no alpha at all | key it (`key_to_alpha.py`) or generate on a route with native alpha |
| `alpha channel is fully opaque; a painted checkerboard or a missing key-out is not transparency` | alpha exists, nothing is transparent | the key-out was never run, or the key colour was wrong |
| `baked checkerboard: N px blocks of ... cover D% of the image` | transparency was painted, not made | regenerate on a flat key colour with `background` omitted |
| `size is AxB but WxH was expected` | wrong cell | regrid to the exact size, or the canvas in the bible is wrong |
| `N colours, over the M allowed by --max-colors` | palette drift | `pixel_normalize.py --palette` or `--colors`; regenerate if the composition is off |
| `the subject touches the left/right/top/bottom edge` | the framing is cut | regenerate with breathing room; never crop to pass |
| `the bottom-center pivot does not fall inside the WxH cell` | the cell is wrong for the art | fix the canvas, not the art |
| `problems: none` and a fringe share well under 1% | measured transparency | proceed to record |

For a keyed asset, `key_to_alpha.py` exit 4 with `N key-coloured pixels remain visible (#HEX)` is a failed asset, not a warning: change the key colour, raise the tolerance only when the subject genuinely contains a near-key colour, or regenerate.
