---
name: video-generation
description: "Trigger: make a video, video_assets, video_compose, create a short, explainer video, narrated video, add voiceover, stock footage video, render a video. Run preflight first and stop with its remedies, then plan, script, sample the narration, assets, compose, render, probe."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.0"
---

## Activation Contract

Use for a video production: a short, an explainer, a narrated piece, a silent stock cut. Not a still image (`image-generation`); to read an existing file, `probe`.

## Hard Rules

- `video_assets` `preflight` first, for the sections this piece uses: before any plan, script, search, narration or render.
- `ok: false` means stop: no plan, no script, no fetch, no render. Report each `remedy` verbatim; each names `/video-generation`. Never pick or switch an option, ask for another provider, or offer a generated alternative. Resume when a fresh preflight answers `ok: true`.
- No operation takes a provider, an engine or an option: the configured option is the only one used.
- Report every refusal verbatim and stop on it. A `hyperframes` refusal is final: no fallback to `ffmpeg`, no retry.
- Media comes from the tools only: never name a file they did not record.

## Decision Gates

| After | Stop for approval before |
| --- | --- |
| `plan` written | `script` |
| One `narrate` with `sample: true` | the batch narration |
| `timeline` written | `render` |

One approval covers one gate only.

## Execution Steps

1. `video_assets` `preflight`; stop per the Hard Rules.
2. `plan`; gate.
3. `script`; one `narrate` with `sample: true`; gate.
4. `scene_plan`; `stock_search`, `stock_fetch`, `narrate`; then `music_search` with `music_fetch`, or `music_synthesize`.
5. `timeline`; gate.
6. `video_compose` `render`, then `probe`; the review; the report.

## Output Contract

Each phase writes its artifact with `artifact_write`; the next reads it with `artifact_read`; `status` resumes. Report the remedies verbatim, the output file, the determinism line, the probe numbers, every licence and attribution.

## References

One file per phase, all under `references/`; load only the phase that runs:

| Phase | Load |
| --- | --- |
| Plan | `plan.md` |
| Script, voice | `script-voice.md` |
| Stock | `stock.md` |
| Music, audio | `music-audio.md` |
| Compose | `compose.md` |
| HyperFrames | `hyperframes.md` |
| Review | `qc-review.md` |
| Shot words | `prompting.md` |
| Kind: explainer, social short, demo, b-roll | `workflows/explainer.md`, `workflows/short-social.md`, `workflows/product-demo.md`, `workflows/silent-broll.md` |

- `assets/plan.json`, `assets/script.json`, `assets/scene_plan.json`, `assets/timeline.json` — templates.
- `NOTICE.md`: attribution.
