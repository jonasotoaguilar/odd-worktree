---
name: image-generation
description: "Trigger: generate an image, image_generate, create a picture, make a logo, draw an illustration, generate a PNG. Use image_generate with the ChatGPT subscription login, send the prompt verbatim and keep the saved original."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.0"
---

## Activation Contract

Use when the person explicitly asks for a raster image: an illustration, logo, icon or texture. Not for diagrams or source-native art (SVG, CSS, canvas) — write source — and not to inspect an existing image; use `read`.

## Hard Rules

- Only on an explicit request or after approval; never decorate an answer with an unrequested image.
- One model only, `chatgpt-subscription` (the person's ChatGPT subscription). Never switch to API billing, another provider or a local model, not even as a fallback.
- The prompt stays verbatim, up to 32,000 characters; ask before rewording it.
- One call, one result: never rerun for a better one, on failure, or because it looks slow.
- The saved file is the original: never overwrite, move, re-encode or delete it.

## Decision Gates

| Situation | Action |
| --- | --- |
| Explicit request | One `image_generate` call, prompt verbatim |
| Source-native target | Write the source; no image tool |
| Refusal naming `/login openai-codex` | Report it and stop; no other billing |
| Token has no account id | Report the re-login line; borrow no account |
| Rejected bytes, timeout, abort | Report it verbatim; never retry silently |

## Execution Steps

1. Confirm a raster image is wanted and no source-native output fits.
2. Pass the prompt as written; omit `model` or name `chatgpt-subscription`.
3. Call it once and wait; inspect the inline image, its `image/png` MIME and the path.
4. Report the absolute path and say the file is temporary, not project storage.

## Output Contract

Return the inline image, its absolute path and one line saying the file is temporary. On a refusal return the tool's sentence unchanged with the one action it names — usually Pi's `/login openai-codex`, the ChatGPT subscription login it already holds — never a retry through another billing path, and never an image the tool did not return.

## References

- `../../README.md` — requirements, the surface and the login this tool needs.
