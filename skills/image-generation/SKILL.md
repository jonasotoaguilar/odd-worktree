---
name: image-generation
description: "Trigger: generate an image, image_generate, create a picture, make a logo, draw an illustration, generate a PNG. Use image_generate with the model the person picked in /image-model or the ChatGPT subscription default, send the prompt verbatim and keep the saved original."
license: Apache-2.0
metadata:
  author: gentleman-programming
  version: "1.2"
---

## Activation Contract

Use when the person explicitly asks for a raster image: an illustration, logo, icon or texture. Not for diagrams or source-native art (SVG, CSS, canvas) — write source — and not to inspect an existing image; use `read`.

## Hard Rules

- Only on an explicit request or after approval; never decorate an answer with an unrequested image.
- `model` offers exactly what the tool can dispatch, in this order: the model `/image-model` stored, provider-qualified as `<provider>:<model>` (`codex`, `openai`, `google` or `openrouter`), then `chatgpt-subscription`, then `local:<id>` for each installed local model the local runtime binding can generate in process. Omit it for the subscription; never invent a value, and never pass a model the tool did not declare. A `codex:<routing id>` pick goes through that same subscription login and asks for that routing model.
- A provider that is missing from that list was never selected in `/image-model`, or is not one this build can send — never say it does not exist. A provider Pi holds no credential for is refused when named, with its status and the remedy; report that sentence and stop, never swap it for the subscription or another provider.
- The subscription is the ChatGPT subscription the person already has. Never switch to API billing, another provider or a different model, local included, not even as a fallback.
- The subscription login is Pi's own `/login` menu: the image login this package registers (`/login codex-images`), or — when that login is absent — the ChatGPT/Codex account login Pi already stores (`/login openai-codex`). A refusal names the login that actually failed: renew the one it names, never offer the other as an alternative, never ask for a second account, never run a login command of this package, and never switch accounts after a failure or a renewal.
- A local model is the only route that takes `seed`, `size` and `steps`: pass them only when the person asks for that exact image again or names a size or step count, and pass the values they named — never invent a seed. On the subscription or a provider model those three are refused with one fixed sentence naming what that route takes; report it and drop them, never silently.
- The prompt stays verbatim, up to 32,000 characters; ask before rewording it.
- One call, one result: never rerun for a better one, on failure, or because it looks slow.
- The saved file is the original: never overwrite, move, re-encode or delete it.

## Decision Gates

| Situation | Action |
| --- | --- |
| Explicit request | One `image_generate` call, prompt verbatim |
| A provider model is wanted | Name the exact value the schema declares, `<provider>:<model>`; omit `model` for the subscription |
| A local model is wanted | Name the `local:<id>` value the schema declares; it must be installed and the local runtime binding present, and a refusal saying the runtime is not installed is final |
| Source-native target | Write the source; no image tool |
| Refusal naming a provider's status | Report that sentence unchanged with the remedy it names; never substitute another provider |
| Refusal naming `/login codex-images` and `/login openai-codex` | No login at all: report it and let the person pick either; no other billing exists |
| Refusal naming `/login codex-images` alone | The image login is present but unusable, or was rejected: report it, offer only renewing that login, and never the account login |
| Refusal naming `/login openai-codex` alone | The image login is absent and the account login is the one that failed: report it, offer only renewing the account login, and never the image login or a second account |
| Token has no account id | Report the re-login line; borrow no account |
| Rejected bytes, timeout, abort | Report it verbatim; never retry silently |
| Local image returned | Report its `seed:` line too, and the `size` and `steps` you passed, so the same call reproduces it |
| The person wants that same image again | Call the local model with the `seed:` value it reported, the same `size` and `steps`, and the same prompt |
| A generation option is refused | `seed`, `size` and `steps` are local-only; on the subscription or a provider model report the refusal and send none of them |

## Execution Steps

1. Confirm a raster image is wanted and no source-native output fits.
2. Pass the prompt as written; omit `model` for the subscription, or name one of the values the schema declares. Add `seed`, `size` or `steps` only with a `local:<id>` model, and only with the values the person named.
3. Call it once and wait; inspect the inline image, its `image/png` MIME and the path. A local image also carries `seed: <n>`, which is how the person asks for that same image again.
4. Report the absolute path and say the original lives in Pi's generated-images directory, in this session's own folder — it survives the session, so never call it temporary.

## Output Contract

Return the inline image, its absolute path, the `seed:` line a local image carries together with the `size` and `steps` it ran with, and one line saying where the original lives: Pi's generated-images directory, in this session's own folder, or the directory the call named in `saveDir`. On a refusal return the tool's sentence unchanged with the actions it names, and offer nothing beyond them: a provider's own status and remedy when a selected provider has no credential, both login remedies when no login exists at all (`/login codex-images` first, `/login openai-codex` second), only renewing `/login codex-images` when the image login is present but unusable or was rejected, and only renewing `/login openai-codex` when the image login is absent and that account login is the one that failed. Never a retry through another billing path, never a second account, and never an image the tool did not return.

## References

- `../../README.md` — requirements, the surface and the logins this tool needs.
- `/image-model` — where the other `model` value comes from: the person picks a provider model there and it is stored provider-qualified (`codex:<routing id>`, `openai:<model>`, `google:<model>`, `openrouter:<model>`) in Pi's own `imageGeneration` settings block, which is what makes the tool offer it. It is also where a local catalog model is installed or removed: the tool offers `local:<id>` only for an installed one.
