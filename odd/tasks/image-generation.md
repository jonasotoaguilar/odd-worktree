# image-generation

Ship the ChatGPT subscription slice in `feat/image-generation`; no live login, provider request or plugin removal as part of development.
One Pi tool, one skill. Local inference is deferred; the earlier proxy-based design is superseded.

## Specs

- S1. “no se podria simplificar a una sola tools, que no necesite consultar o algo, que la tool lo diga cuales tiene?”
- S2. “te dije que era para precindir, porque meter pi-codex-image-gen, si es el pi-mono que revisaste ese, como vas a usar algo que queremos sacar. Te pedi revisar los 3 para implementar nuestra generacion de imagenes propia con subs como de openai o con modelos locales”
- S3. “sin dependencia, sin alguna cli como comfyui, denuevo, queremos algo nativo, no dependencias, te pedid revisarlo para copiar su backend, no para usarlos”
- S4. “bien, ahora con la idea mas encaminada, implementalo, tambien con la skill segun skill creator (solo 1 SKILL.md, nada mas)”
- S5. The tool must recognise the ChatGPT subscription login the person ALREADY has, without asking for a second one. The user asked: "pero el de pi-mono no me lo pedia, me reconocia la sub recuerdo, ese era el paquete que tenia de pi-codex-image". Measured on this machine: `odd-images` and `codex-images` are `configured=false`; `openai-codex` resolves as `OAuth`. The reviewed package never required its own login because it accepted that credential as a fallback.

- S6. No login command of our own. The tool uses the subscription credential Pi already holds and nothing else; the `odd-images` provider and its `/login` entry are removed. The user asked: "el /login odd-images esta demas, deberia ser automatico, hay que sacar ese command."
- S7. The subscription surface must be complete, not a generate-only slice: the configuration file with its keys and environment overrides, the four save modes, image editing with references, the three output formats with their own validation, native transparency, and the opt-in images transport. The user asked: "igual lo de codex lo pusiste completo? como lo de archivo de config para el modelo y demas, no me construyas nada a medias".

## Approved design

- One `image_generate` tool with a required `prompt` (nonblank, max 32,000 characters) and optional `model` enum containing `chatgpt-subscription`. The enum and description are fixed at registration; no per-turn refresh, model listing tool, status command or background probe. Resolve login only on invocation using Pi's provider registry; never use the chat login, API billing or any other provider as a fallback.
- A Pi-owned auth registration (`odd-images`, `/login odd-images`) provides the separate OAuth flow. The package owns the protocol adapter, with the reviewed Codex backend as reference; only built-in runtime primitives and existing Pi APIs. One fixed private Codex Responses endpoint with `image_generation`; no second route, no replay or automatic retry, no telemetry. Backend-selected image model; no local models in v1. A later local slice must prove embedded inference, not use `baseUrl`, a CLI or another server.
- Return an inline image and a path to the original saved without overwriting. Bound network bodies, cancellation, file bytes and output format. Save outside the project by default in a private OS-temp directory; never imply that this is durable project storage. Failures must distinguish missing login, rejected auth/backend and indeterminate generation without logging secrets or raw bodies.

## Tasks
- [ ] T6 (S7) worker: image preferences as ROWS on `/gentle:customize`, never a file of this package: `Save mode`, `Image format`, `Background`, `Transport` as toggle rows and one button row to set the custom directory through the inline input, all stored by the shell API and applied on the next call. Amends invariant 2's closed count of owned preferences and its test. Per-call parameters override a stored row; no environment variables. Risk: item 3 (a user-visible settings surface).
- [ ] T7 (S7) worker: the four save modes `none`/`project`/`global`/`custom`, no overwrite, and the session-scoped project path. Risk: item 1 (writing outside the temp area on request).
- [ ] T8 (S7) worker: image editing through `referencedImagePaths` (1-5 local files) and `numLastImagesToInclude` (conversation images), never both. Risk: item 2 (reads untrusted local files and session content).
- [ ] T9 (S7) worker: `outputFormat` png/jpeg/webp with per-format header validation, and `background` transparent/opaque/auto with native alpha preserved on edits. Risk: item 6 until the format tests exist.
- [ ] T10 (S7) worker: the opt-in `images` transport (PNG-only, automatic size/quality), selectable by parameter and configuration, with no automatic fallback between transports. Risk: item 2.
- [ ] T5 (S2–S6) worker: delete the owned OAuth provider and its command, resolve only the existing `openai-codex` OAuth credential, and update tool, docs, skill and tests. Risk: item 2.
- [ ] T4 (S2–S5) worker: accept the already-present `openai-codex` OAuth credential when the owned login is absent, without account switching. Risk: item 2.

- [x] T1 (S2–S3) worker: Pi-owned OAuth provider `odd-images` and auth resolution tests. Risk: item 2 (credential boundary). Commit: `8607797`. Focused suite: 46 passed; independent recheck cleared the original blockers. Pi offline confirmed provider registration and the missing-login error. This security work unit exceeds the 400-line review target; OAuth and its tests stay together.
- [x] T2 (S2–S3) worker: bounded Codex Responses SSE transport and tests. Risk: item 2 (outbound credential and untrusted response boundary). Commit: `1f5e563`. Focused suite: 21 passed; independent recheck cleared all original blockers. This security work unit exceeds the 400-line review target; transport and its tests stay together.
- [x] T3 (S1–S4) worker: single tool, original and image result, package registration, one `SKILL.md`, user-facing docs and integration tests. Risk: item 2 (new tool and file boundary). Commits: `83c3558`, corrections `3c6e46d` and `bb4785a`. Focused tool+surface suite: 64 passed; tool suite 39 passed. Integrated suite on the final tree: 4235 tests, 4229 pass, 0 fail, 5 skipped, 1 pre-existing TODO; shell API suite 893 tests, 0 fail. `npm pack --dry-run` ships one skill file. Independent verification cleared both reported blockers; the post-verification wording fix is parent-verified only, not independently re-verified (verifier budget spent). A pre-existing flake in `tools/issues-section.test.js` "S9 (T10)" reproduces on the baseline one run in two (4128 tests: 4088 pass, 1 fail) and on this tree one in two, so it is not a regression of this feature. This unit exceeds the 400-line review target: tool, skill, docs and tests stay together.

## Log

- L1. “/home/jona/dev/upstream/gentle-image-flow y /home/jona/dev/upstream/pi-mono son ejemplos de plugins para pi con tools de generacion de imagen, ocupo el segundo, de generacion con codex. Me gustaria que exploraras todo lo que ofrecen y como.

  Quisiera precindidr de ambos e integrar a odd-worktree unas tools de generacion de imagen con provider externos y modelos locales, con una skill para la correcta generacion.”
- L2. “primero explicame como funcionan ambos, luego propon un diseno basado en lo mejor de lo revisado”.
- L3. “sin dependencia, sin alguna cli como comfyui, denuevo, queremos algo nativo, no dependencias, te pedid revisarlo para copiar su backend, no para usarlos”.
- L4. “no se podria simplificar a una sola tools, que no necesite consultar o algo, que la tool lo diga cuales tiene?”
- L5. “como que en cada turno? que hablas, que ineficiente, piensa en el diseno, investiga, como propones esa mierda”.
- L6. “bien, ahora con la idea mas encaminada, implementalo, tambien con la skill segun skill creator (solo 1 SKILL.md, nada mas)”.
- L7. The earlier openai-wire/local proxy, artifact tool and slash command tasks are dropped. No external dependencies, local runtime, extra skill assets or model capability probes in this slice.
- L8. Delivered: one `image_generate` tool on the ChatGPT subscription, a Pi-owned `odd-images` login, one `SKILL.md`, no dependency. Not delivered, and therefore still open against the original request: local models. S2 reads "con subs como de openai o con modelos locales"; embedded inference cannot ship without a runtime, and a `baseUrl` server is the dependency the user rejected. A local slice needs its own decision.
- L9. "pero el de pi-mono no me lo pedia, me reconocia la sub recuerdo, ese era el paquete que tenia de pi-codex-image" — constraint confirmed by measurement: `odd-images`/`codex-images` unset, `openai-codex` OAuth configured. S5 and T4 added; the fallback keeps every fail-closed rule: owned login first, OAuth source only, no account switch after a failure, no chat plan-sharing token, no API key.
- L10. "el /login odd-images esta demas, deberia ser automatico, hay que sacar ese command" — S6 and T5 added. T1's OAuth client, PKCE flow and loopback listener are deleted rather than left unused; the resolver keeps one credential source, and the refusal sentence names the Codex login the person already has.
- L11. "igual lo de codex lo pusiste completo? como lo de archivo de config para el modelo y demas, no me construyas nada a medias" — S7 and T6-T10 added. The generate-only slice is acknowledged as half the surface; the remaining parity is scoped before the feature can be called done.
- L12. "config no lo pondria en extension, de dije que copies el funcionamiento, no literal, si tenemos nuestro propio pplugin, puede ser dentro de gentle-ai u otro, si este plugin es para gentle-shell" — T6 rewritten: the file is dropped; the settings become rows on the package's own customize page, stored by the shell API, and invariant 2's closed count is amended in the same unit.
