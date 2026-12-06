---
name: video-generation
description: "Trigger: make a video, video_assets, video_compose, create a short, explainer video, narrated video, add voiceover, stock footage video, generated clip, render a video."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.0"
---

## Activation Contract

Use for a video production: a short, explainer, narrated or silent stock or generated cut. Not a still image (`image-generation`); `probe` reads a file.

## Hard Rules

- `video_assets` `preflight` first, for the sections this piece uses, before any other step.
- `ok: false` means stop: no plan, script, fetch or render. Report each `remedy` verbatim, naming `/video-generation`. Never switch an option or work around it. Resume on a fresh `ok: true`.
- The `video` option decides the pixels: `pexels` or `pixabay` fetch stock, a `wan*` entry generates, a piece is never both. No operation takes a provider, engine or option: the configured option is the only one used, nothing is chosen by the model.
- Report every refusal verbatim and stop; a `hyperframes` refusal is final: no `ffmpeg` fallback, no retry.
- Media comes from the tools only: name no file they did not record.

## Decision Gates

| After | Stop for approval before |
| --- | --- |
| `plan` written | `script` |
| One `narrate` with `sample: true` | the batch |
| One `video_generate` sample clip | the longer clip |
| `timeline` written | `render` |

One approval, one gate.

## Execution Steps

1. `video_assets` `preflight`; stop on it.
2. `plan`; gate.
3. `script`; one `narrate` with `sample: true`; gate.
4. `scene_plan`; stock (`stock_search`, `stock_fetch`), `file_import`, or a `video_generate` sample; gate; `narrate`; then `music_search`, `music_fetch` or `music_synthesize`.
5. `timeline`; gate.
6. `video_compose` `render`, `probe`; the review, the report; `publish_package` once it passes.

## Output Contract

Each phase writes its artifact with `artifact_write`, reads it with `artifact_read`; `status` resumes. Report the output file, the determinism line, the probe numbers, every licence and attribution.

## References

One file per phase under `references/`; load only its phase:

| Phase | Load |
| --- | --- |
| Plan | `plan.md` |
| Script | `script-voice.md` |
| Stock | `stock.md` |
| Generate | `generate.md`, `clip-craft.md` |
| Music | `music-audio.md` |
| Compose | `compose.md` |
| Publish | `publish.md` |
| HyperFrames | `hyperframes.md` |
| Review | `qc-review.md` |
| Words | `prompting.md` |
| Kind | `workflows/explainer.md`, `workflows/short-social.md`, `workflows/product-demo.md`, `workflows/silent-broll.md` |

- `assets/plan.json`, `assets/script.json`, `assets/scene_plan.json`, `assets/timeline.json`, `assets/publish.json` — templates; `NOTICE.md`: attribution.
