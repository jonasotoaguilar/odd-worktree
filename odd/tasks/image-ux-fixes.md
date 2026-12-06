# image-ux-fixes — image generation command: panels, thinking, card design, art paths

Feature: four TUI bugs in the `/image-generation` command and one output-layout change in the skill.
Branch: `feat/image-ux-fixes` · Worktree: `../odd-worktree-worktrees/image-ux-fixes`

## Specs

S1. Entering a local model that is not installed shows the `Install <model>?` confirmation as a panel change: the confirmation replaces the content of the current panel (the same panel the model list is in). It never opens as a second panel behind the list.

S2. Choosing a model in an external provider's model list applies that choice: after `enter` on the entry, the panel's `model: ...` line and the persisted selection show the chosen model, together with the thinking level chosen with it. Reported case: choosing `gpt-6.1-terra` with thinking `medium` must leave the image generation selection at `gpt-6.1-terra` + `medium`.

S3. The `image_generate` tool card must respect the same neon/float design as every other tool card of this package.

S4. The thinking level of the selected model is shown wherever a model is shown, for every model that has one: the panel's `model:` line, the tool card, the tool's own result/summary line (`image_generate · codex:gpt-6-astra · medium · image/png · …`), the `default:` cell of each provider row (`default: <model> · <thinking>`), and each entry of a model list. A model with no thinking level shows no thinking field anywhere.

S5. `art/staging` is never versioned: it holds temporary files that stay local. Whatever uses it — script or tool — ensures the target project's `.gitignore` ignores it when the file exists without that entry, and that works whether the session stands in the primary checkout or in a worktree of it.

S6. The skill's layout: `art/` holds everything transversal to art — `art/staging/` (unversioned, S5) and the two generated JSON documents (`art/art-bible.json`, `art/asset-manifest.json`). Final raster assets live at the repository root under `assets/` (for example `assets/brand/`), never inside `art/`, because `assets/` is the convention repositories already have.

S7. The panel header states the scope of the model selection, not only the scope of the provider selection: the `model:` line names its own scope the way the `provider:` line names its. A model chosen for the project stays associated with the project even when it names the same model the global selection names.

S8. The panel title counts only what its own screen lists: the root panel is titled `Image generation` with no `· 2 sections`, and each sub-panel keeps its own count (`Image generation · 4 providers`, `Image generation · 4 local models`).

S9. The local model list keeps every entry of one family contiguous: the dominant family (the one with most entries) is listed first as one run, every other family follows as its own run, and the order inside a family is the catalog's. Today's catalog therefore lists the three `general` models, then `pixel art` (Pixel Art XL) last.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1 | inline | — |
| T2 | S2, S7, S8, S9 | writer | — |
| T3 | S4 | inline | — |
| T4 | S3 | writer | — |
| T5 | S5, S6 | writer | — |
| T6 | docs + full suite | inline | — |

## Log

L1 (user, verbatim): "entontre varios bugs en comando image-generatio, el primer es para instalar mira [Image#1] al darle para instalar se abrio pero quedo atras, cuando debrio ser un cambio de panel [Image#2] como cuando le doy click a seleccionar modelo en provider extenerla, aunque este funciona mal, o no funciona, le di cambia a modelo 6.1 terra con thining medium y no me lo cambio. [Image#3] el diseno de la tool tambien esta mal, debe respetar diseno neon/float como todas las demas, ademas de el modelo le falto el thinking que usa, en el comando igual falta que lo muestre [Image#4] y en los default igual el thinking [Image#5] (para los que tienen thinking claro, alguno creo que no tienen, al menos codex procider lo tiene)."

L8 (user, verbatim): "[Image#10] y en local esta mal el orden, deja los general junto, el diferente que es pixel art al final"

L7 (user, verbatim): "[Image#9] ahi igual deberia salir el thinking si tiene"

L6 (user, verbatim): "[Image#8] y eso que dice \"2 seciotns no tiene sentido esta demas" + "dentro de cada un osi, puies dice total prover y modelo, pero el principal eso de sections esta demas"

L5 (user, verbatim): "[Image#7] y ahora revise y si lo cambio creo, pero se actualizo recien cuando cerre el panel, debio ser en calietne, enseguida"

L4 (user, verbatim): "[Image#6] otro punto que me falto es que en image generatio sale el provider y modelo pero no sale si es es el selecionado global o por proyecto."

L3 (user, verbatim): "otro punto que me falto es que en image generatio sale el provider y modelo pero no sale si es es el selecionado global o por proyecto. (si luego selecciono uno por proyecto queda ese asociado al proyecto claro, aunque sea el mismo)"

L2 (user, verbatim): "otro punto que me falto mencion es que art/stating no se versiona son archvios temporales, que se matienen en local nomas, por l oque nose si por scripts o tool, lo que lo use lo agregue .gitignore del proyecto si no la tenia para no versionarla. (considerando que puede trabajr en el chekout prinipal la sesion o estar ahi pero trabjr en un worktree, quzas es script sea mejor que lo agreguen si usa). y ademas cambiar dodne va el resultado, creo que seria editar la skills, seria art/ stating/ (no versionada) 2.json (los 2 json que genera de arte) assets/ brand/ (por ejemplo lso logos) o sea en art/ para lo transversal de arte y los aseets resultados final en root no dentro de art, esto porque assets es un aconvecion ya de repos, queda mejor ahi en vez de dentro de art"
