# image-ux-fixes — image generation command: panels, thinking, card design, art paths

Feature: four TUI bugs in the `/image-generation` command and one output-layout change in the skill.
Branch: `feat/image-ux-fixes` · Worktree: `../odd-worktree-worktrees/image-ux-fixes`

## Specs

S1. Entering a local model that is not installed shows the `Install <model>?` confirmation as a panel change: the confirmation replaces the content of the current panel (the same panel the model list is in). It never opens as a second panel behind the list.

S2. Choosing a model in an external provider's model list applies that choice on the next frame, without closing the panel: after `enter` on the entry, the panel's `model: ...` line and the persisted selection show the chosen model, in the document the provider selection lives in. Reported case: choosing `gpt-6.1-terra` must leave the image generation selection at `gpt-6.1-terra` where the provider lives, visible immediately. (The thinking level this spec first named in the same sentence is removed by S10.)

S3. The `image_generate` tool card must respect the same neon/float design as every other tool card of this package.

S4 (superseded by S10): the first pass asked for the thinking level to be shown wherever a model is shown. The investigation below found the level is never transmitted, so S10 removes it.

S5. `art/staging` is never versioned: it holds temporary files that stay local. Whatever uses it — script or tool — ensures the target project's `.gitignore` ignores it, and that works whether the session stands in the primary checkout or in a worktree of it. The rule both halves implement, in this order: (1) an EXCEPTION the file already carves for one draft inside the directory (a `!` line anchored there, literal or glob) means nothing is written and nothing is said — the directory rule is never appended over it; a negation of the directory itself is not such an exception, and a bare file name cannot re-include a file under an excluded directory, so it is not one either. (2) With git, protection holds only when `git check-ignore` ignores all four probes — `art/staging/probe.png`, `art/staging/probe.psd`, `art/staging/sub/probe.png`, `art/staging/sub/probe.psd` — so a rule about one format, or about one level, never passes for coverage. (3) Without git, the text fallback reads the file the way git does (CR of a CRLF, trailing unescaped spaces, leading whitespace significant, one `!` and one `/` prefix) and the LAST line naming the directory decides, in any of the four spellings `art/staging`, `art/staging/`, `art/staging/*`, `art/staging/**`, or as a glob matching it; it prints one line, `art/staging/ was checked without git: <reason>, so the entry was read from .gitignore.` (4) Everywhere: bytes in and bytes out, no duplicate entry, a directory at or below `art/staging` triggers the same guard, and nothing ever aborts the caller's work — a missing git, a directory outside a repository, an unreadable or unwritable `.gitignore` is silence or that one line.

S6. The skill's layout: `art/` holds everything transversal to art — `art/staging/` (unversioned, S5) and the two generated JSON documents (`art/art-bible.json`, `art/asset-manifest.json`). Final raster assets live at the repository root under `assets/` (for example `assets/brand/`), never inside `art/`, because `assets/` is the convention repositories already have.

S7. The panel header states the scope of the model selection, not only the scope of the provider selection: the `model:` line names its own scope the way the `provider:` line names its. A model chosen for the project stays associated with the project even when it names the same model the global selection names.

S8. The panel title counts only what its own screen lists: the root panel is titled `Image generation` with no `· 2 sections`, and each sub-panel keeps its own count (`Image generation · 4 providers`, `Image generation · 4 local models`).

S9. The local model list keeps every entry of one family contiguous: the dominant family (the one with most entries) is listed first as one run, every other family follows as its own run, and the order inside a family is the catalog's. Today's catalog therefore lists the three `general` models, then `pixel art` (Pixel Art XL) last.

S10. The thinking/effort surface is removed entirely, with no legacy: nothing stores, reads, writes, offers or displays a thinking level. `/image-generation` offers model selection only — no effort step after a model pick, no `<provider>Effort` key written or read, no level in the header, in a provider row, in a model list, in the tool's answer line or in the image card — and an existing `codexEffort`-style value is neither read nor deleted. Evidence: the codex image request body carries `model`, `store`, `stream`, `instructions`, `input`, `tools: [{ type: 'image_generation', output_format, background? }]`, `tool_choice`, `parallel_tool_calls`, `text: { verbosity: 'low' }` and no reasoning field; the upstream reference this transport was based on (pi-mono `packages/pi-codex-image-gen`) builds the same body and notes `include removed (not needed without reasoning)`; and Pi's image models report no thinking levels.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1 | writer | 4cd9cd6 |
| T2 | S2, S7, S8, S9 | writer | 4cd9cd6 |
| T3 | S4 | writer | 4cd9cd6 (superseded by T7) |
| T4 | S3 | writer | ffd4134 |
| T5 | S5, S6 | writer | 82edfeb, f71e989, 215dedf, bf79776, c8f80aa, 3727320, 50f86b0, 319a06c |
| T6 | docs + full suite | inline | 9966c8a, 88362ce, 97a8c7e |
| T7 | S10 | writer | 2dd4fa8 |

## Slices

Seventeen commits on `feat/image-ux-fixes` (base `98968d4`), each one behaviour set with its tests and, where it changed behaviour, its docs. The ~400-line slice was exceeded on purpose in the panel and S5 units: their hunks all share the same files, so splitting them would have been hunk surgery, not review.

| Commit | What | Specs |
| --- | --- | --- |
| 4cd9cd6 | the panel: install page, pick in its own scope, scope + level in the header, title count, local runs | S1, S2, S7, S8, S9, S4 |
| 82edfeb | the skill: `art/staging` ignored by the scripts, finals under `assets/` | S5, S6 |
| ffd4134 | the image card, gated by the `Card tool` line | S3 |
| 9966c8a | docs for the panel and the card | — |
| f71e989 | the ignore rule asks git, reads and writes bytes | S5 |
| 8e25598 | the documents win over the cached snapshot; one level rule; honest scope label | S2, S4, S7 |
| 215dedf | probes cover the folder; the fallback honours order | S5 |
| 76e64e2 | no level without metadata; local scope; the tool ensures the entry | S4, S7, S5 |
| 88362ce | docs: level, scope, read order, staging guard | — |
| bf79776 | one gitignore rule, read the way git reads it | S5 |
| f5f1614 | the tool reads the ignore rule the way git does | S5 |
| 2dd4fa8 | the thinking surface removed, no legacy | S10 |
| 97a8c7e | docs drop the thinking level | — |
| c8f80aa | four probes and an exception never overwritten (scripts) | S5 |
| 3727320 | the tool's half of that rule | S5 |
| 50f86b0 | one staging sentence for both halves, and the docs | S5 |
| 319a06c | the wildcard and CRLF shapes pinned | S5 |

## Log

L14 (verification, round five — final): S1, S2, S3, S6, S7, S8, S9, S10 met. S5 met after four rounds: all four round-four blockers are gone (`!art/stag*/` appended and ignored; the `hero.png` exception preserved byte for byte with git off PATH; `art/staging/*.psd` + `art/staging/sub/*.png` no longer passes for coverage; a save into `art/staging/sub` is protected), the tool's rule, the scripts' rule and `git check-ignore` agree on ten shapes with and without git on PATH, and the suite is green (`5,182` tests, `5,138` passed, `43` skipped, `1` TODO, `0` failed). Round five cost two relaunches: one verifier stalled 30 minutes inside a codemode script, one refused for a missing baseline; the third run was given `98968d4` and a narrow, linear brief.

L12 (user, verbatim): "investiga entonces si acepta el thiking sino estaba demas y hay que sacarlo completo sin legacy, dejando solo seleccion de modelo. /home/jona/dev/upstream/pi-mono porque en el que nos basamos fue en el de codex plugin de pi dentro de ese proyecto y recuerdo que dejaba thjinking creo, al menos para el de codex creo que seria, los demas quizqsaa no, revisalo y las docs relacionadas, sino como te digo esta ddmas y se debe sacar todo eso"

L13 (investigation evidence): pi-mono `packages/pi-codex-image-gen/extensions/index.ts:471-500` builds the request body with `model`, `store`, `stream`, `prompt_cache_key`, `tools: [{ type: 'image_generation', output_format, … }]`, `tool_choice`, `parallel_tool_calls: false`, `text: { verbosity: 'low' }` and nothing reasoning-related, with the comment `#14: include removed (not needed without reasoning)`; a grep for `effort|thinking|reasoning` in that package finds only token counters, and the only reasoning support in pi-mono is the separate `pi-openai-reasoning` package for chat models. Our own `lib/image-generation/subscription.js:141-156` matches that body. Conclusion: the level is decorative, so S10 removes it and only model selection stays.

L11 (verification reproductions, recorded so no round has to reconstruct them): baseline for behaviour comparisons is the branch's fork point 98968d4 (origin/main had moved to 4b923e2, which is not the baseline). S4: a project document holding `{provider:'codex', codexModel:'gpt-6-astra', codexEffort:'high'}` with a ready codex registry that does not list that model must show no level in the frame and none in `image_generate`'s answer line. S5(a): a repo whose `.gitignore` is only `art/staging/draft.png` must gain `art/staging/` and then ignore `art/staging/real-draft.png`. S5(b): `art/staging/` followed by `!art/staging/` with git off PATH must append the entry and print one warning. S5(c): a call with `saveDir: 'art/staging'` in a repo whose `.gitignore` is `notes.txt` must leave the saved file ignored, and an unwritable `.gitignore` must never fail the save. S7: `provider: 'local:sd-turbo'` must read `model: SD-Turbo · project` or `· global` following the document that supplies it.

L10 (independent verification, round two): S1, S2, S3, S6, S8, S9 met (S2's stale-snapshot failure is gone with Pi's real `getSettings`). Decisions taken here: (a) S4 — absent model metadata substantiates nothing, so a stored level is never claimed without the model reporting it; (b) S7 — a stored local model names its own scope on the model half too; (c) S5 — the rule is protected only when it really covers the directory (a single-file rule is not protection) and the fallback without git honours a later negation; (d) S5 — the tool itself ensures the entry when it saves into `art/staging`, because the user named whichever component uses it; (e) S2's read-order reversal is accepted as intended: with a stale host snapshot, document defaults for `background`/`outputFormat` now win too, which is the same truth, and it is recorded in the reference.

L9 (independent verification, first pass): S1, S3, S8, S9 met. Defects found and reopened: S2 (with Pi's real `getSettings` snapshot behind `pi.getSettings`, the frame after a pick still shows the old model), S4 (the tool prints a level the routed model does not report, reachable through a normal picker transition that leaves `<provider>Effort` behind), S5 (`_common.py` counts a `!art/staging/` negation as protection, and a non-UTF-8 `.gitignore` aborts `init`), S6 (approved hero references still land in `art/references/`), S7 (the model half labels `project` while the merged read supplies the model from the global structured key). Verifier's regression tests and reproduction commands are in its report; the branch base is 6 commits behind `origin/main` (4b923e2).

L1 (user, verbatim): "entontre varios bugs en comando image-generatio, el primer es para instalar mira [Image#1] al darle para instalar se abrio pero quedo atras, cuando debrio ser un cambio de panel [Image#2] como cuando le doy click a seleccionar modelo en provider extenerla, aunque este funciona mal, o no funciona, le di cambia a modelo 6.1 terra con thining medium y no me lo cambio. [Image#3] el diseno de la tool tambien esta mal, debe respetar diseno neon/float como todas las demas, ademas de el modelo le falto el thinking que usa, en el comando igual falta que lo muestre [Image#4] y en los default igual el thinking [Image#5] (para los que tienen thinking claro, alguno creo que no tienen, al menos codex procider lo tiene)."

L8 (user, verbatim): "[Image#10] y en local esta mal el orden, deja los general junto, el diferente que es pixel art al final"

L7 (user, verbatim): "[Image#9] ahi igual deberia salir el thinking si tiene"

L6 (user, verbatim): "[Image#8] y eso que dice \"2 seciotns no tiene sentido esta demas" + "dentro de cada un osi, puies dice total prover y modelo, pero el principal eso de sections esta demas"

L5 (user, verbatim): "[Image#7] y ahora revise y si lo cambio creo, pero se actualizo recien cuando cerre el panel, debio ser en calietne, enseguida"

L4 (user, verbatim): "[Image#6] otro punto que me falto es que en image generatio sale el provider y modelo pero no sale si es es el selecionado global o por proyecto."

L3 (user, verbatim): "otro punto que me falto es que en image generatio sale el provider y modelo pero no sale si es es el selecionado global o por proyecto. (si luego selecciono uno por proyecto queda ese asociado al proyecto claro, aunque sea el mismo)"

L2 (user, verbatim): "otro punto que me falto mencion es que art/stating no se versiona son archvios temporales, que se matienen en local nomas, por l oque nose si por scripts o tool, lo que lo use lo agregue .gitignore del proyecto si no la tenia para no versionarla. (considerando que puede trabajr en el chekout prinipal la sesion o estar ahi pero trabjr en un worktree, quzas es script sea mejor que lo agreguen si usa). y ademas cambiar dodne va el resultado, creo que seria editar la skills, seria art/ stating/ (no versionada) 2.json (los 2 json que genera de arte) assets/ brand/ (por ejemplo lso logos) o sea en art/ para lo transversal de arte y los aseets resultados final en root no dentro de art, esto porque assets es un aconvecion ya de repos, queda mejor ahi en vez de dentro de art"
