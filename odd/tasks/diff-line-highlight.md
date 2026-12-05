# diff-line-highlight

Feature: the `edit` card and the `/files` preview paint a changed line by its
BACKGROUND (same theme roles as today), and the preview reads the whole file
lazily for the focused row with a loading indicator.
Branch: `feat/diff-line-highlight` · Worktree: `odd-worktree-worktrees/diff-line-highlight`

## Specs

S1. The `edit` tool card's diff paints a changed row's TEXT, never a background: the
whole row interior — the `+`/`-` marker and line number, the `│` separator and the
code — wears one foreground role, `toolDiffAdded` for an addition and
`toolDiffRemoved` for a deletion (the theme's warning tone). No `theme.bg`, no fill
behind the glyphs and no band padded out to the row's width. Context rows, hunk
headers, the row width and the wrapped-line (S15) handling keep what they draw today.
The background band was S1 of this document until the human reverted it; the `/files`
preview (S4) keeps its own band and is NOT part of this rule.
User, reverting it: "mejor reviertelo a lo que teniamos antes, que en vez del fondo pinte
la linea completa ... del color de rol para + y el rol warning para las -, lo teniamos
asi antes" and "que pinte el texto, no el fondo". Original request, now superseded: "que
sea como la imagen mejor en vez de colorear la linea que cambia, colorea el fondo de esa
linea, osea colorea la el fondo desde la numeracion, colorea el separador \"|\" y el fondo.
El color el mismo, sigue el mismo rol actual, solo cambia que colorea."

S2. The `/files` preview never truncates: every line of the focused file is
reachable. No 200-line cap, no `maxBytes` cut that drops lines, and no
`preview truncated` notice / `+` on the `top/total` label.
User: "ahora mejor no, que no se trunque el archivo y se pueda ver completo,
tipo IDE".

S3. The preview content is read on demand for the FOCUSED file only — never for
every file when `/files` opens — and while that read is in flight the preview
pane says it is loading. A short file settles within the same paint, so the
indicator is not seen; a long one shows it until the content lands.
User: "claro que el contendio se carga o ve cuando estoy focus del archivo, no
al abrir files bajo demanda), nose si ya lo hace asi, para que largos no sean
tan costosos, y claro que mientras esta cargando sale algun indicador de
loading, para archivos cortos sera instantaneo y ni se notara, pero para
extensos es necesario por si demora un poco."

S4. The preview paints the ADDED lines — the final state, so never removed ones
— with the same background role the `edit` card uses for an addition
(`toolDiffAdded`), over the line-number gutter, the gutter gap and the body out
to the pane width. A line that is not part of the change is drawn as today.
User: "en files igual ira coloreado el diff, igual que en edit, pero aqui claro
como es el resultado final se coloreada solo fondo de linea nuevas (no habrian
quitadas), con el mismo color rol".

S5. Those added lines are the ones the panel already counts against main: the
same comparison it names in the footer / uses for the per-file badge — the merge
base of `refs/heads/<comparison>` and `HEAD`, read against the WORKING TREE so
uncommitted work counts too, exactly as the badge unions the comparison read
with `git status`. A file `added`/`new` against main is all added lines; a
`modified` one highlights the lines the comparison added; a `clean` one
highlights nothing, and with no comparison to read there is no band at all. It
is not derived from the last `edit` call or the last diff the session saw.
User: "pero aqui hay que considerar que no es en base al ultimo edit o diff,
sino en base a los cambios respecto a main ... ahora solo le falta que a esos
archivos en preview se coloreen esos cambios, las linea su fondo."

## Tasks

| ID | Spec | Route | Surface | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | worker | `lib/diff-design.js`, `tools/diff-design.test.js` | `f73ae20` feat(diff-design): paint a changed row's background, not its text |
| T2 | S2, S3 | worker | `lib/files-index.js`, `lib/files-preview.js`, `lib/files-picker-view.js`, `tools/files-preview.test.js`, `tools/files-index.test.js`, `tools/files-picker-view.test.js` | `f807e96` feat(files): preview the whole focused file and band the lines a change adds |
| T3 | S4, S5 | worker | same as T2, plus `extensions/odd-worktree-tools.ts` | `f807e96` (same unit: the panel that reads and the pane that paints) |
| T4 | docs | parent | `docs/reference.md`, `docs/codebase/code-map.md` | this commit docs(files): record the whole-file preview and the added-line band |
| T5 | S1 (`Risk: none`) | parent | - | verified by the suite and one read of the diff: `afterChrome` is only reached from `recolourDiffRow` |
| T6 | S1 (reverted) | worker | `lib/diff-design.js`, `tools/diff-design.test.js`, `docs/reference.md`, `lib/files-picker-view.js`, `tools/shell-card.test.js` | `14a8a2c` |


Test-first: each task adds its RED assertion before the change and keeps every
existing assertion of the suite it touches.

### Slices

1374 authored changed lines over three commits on `feat/diff-line-highlight`:

- `f73ae20` — T1 alone: the edit card's paint, no other surface.
- `f807e96` — T2 and T3 together on purpose: the same three `lib/files-*.js` modules
  carry both the read and the band, so any split would leave a commit whose own tests are
  red. Extension, libs and their suites move as one unit.
- this commit — docs only.

### Evidence

- Focused suites: `tools/diff-design.test.js` 78/78; `tools/files-index.test.js` 43/43;
  the three files suites 170/170 together.
- Full suite in this worktree: 4656 tests, 4583 pass, 67 fail, 5 skipped.
- Baseline full suite on the clean `main` checkout: 4653 tests, 4580 pass, 67 fail, 5
  skipped, and the 81 unique failing test names are IDENTICAL to this worktree's set:
  zero new failures, three net new tests.
- Shell API gate (`npm run test:shell-api`): 893 tests, 892 pass, 0 fail, 1 skipped.
- Not covered: no end-to-end TUI run. The band on a real terminal and the loading row on a
  very large file are verified by the rendered-row assertions, never by a screenshot.

## Log

L1 (user, verbatim):

quier que modifiques diseno de tool edit para card file diseno activo.

actualmente lo que hace es colorear las lineas que cambian, bueno modifiquemos eso.

[Image#1] que sea como la imagen mejor en vez de colorear la linea que cambia,
colorea el fondo de esa linea, osea colorea la el fondo desde la numeracion,
colorea el separador "|" y el fondo. El color el mismo, sigue el mismo rol
actual, solo cambia que colorea.

Tambien modificaremos vista panel files. Primero actualmetne es una preview, esta
truncada a 200 lineas creo, ahora mejor no, que no se trunque el archivo y se
pueda ver completo, tipo IDE, claro que el contendio se carga o ve cuando estoy
focus del archivo, no al abrir files bajo demanda), nose si ya lo hace asi, para
que largos no sean tan costosos, y claro que mientras esta cargando sale algun
indicador de loading, para archivos cortos sera instantaneo y ni se notara, pero
para extensos es necesario por si demora un poco.

Tambien en files igual ira coloreado el diff, igual que en edit, pero aqui claro
como es el resultado final se coloreada solo fondo de linea nuevas (no habrian
quitadas), con el mismo color rol, pero aqui hay que considerar que no es en
base al ultimo edit o diff, sino en base a los cambios respecto a main, esto ya
lo hace para obtener que cambio, sale cuantos commits esta sobre main y que
archivos cambiaron frente a main, ahora solo le falta que a esos archivos en
preview se coloreen esos cambios, las linea su fondo.

L4 (user, verbatim): "otro error, mira edit [Image#2] esta horrible, mejor reviertelo a lo que
teniamos antes, que en vez del fondo pinte la linea completa \"  +149 │ // A delegated child is
handed what to read by the orchestrator that launched it (the feature)\" del  color de rol para +
y el rol warning para las -, lo teniamos asi antes" and "que pinte el texto, no el fondo".

L3 (parent decision, T2 delivered): the per-LINE clip of 400 columns stays.
S2 is about the FILE never being cut, and a clipped line is marked with its own
`…` while the pane still wraps — so this is not the truncation Jona reported. It
stays as the one bound that keeps a minified line from flooding the paint.

L2 (evidence, explore): `edit` diff rows come from `recolourDiffRow`
(`lib/diff-design.js:536`), role chosen at :565, painted foreground-only at
:578-586; a background paint seam already exists
(`paintBackground` / `paint.bg`, `lib/file-card.js:391-402`). The preview bound
is `FILE_PREVIEW_LIMITS = {maxBytes: 64*1024, maxLines: 200, maxLineWidth: 400}`
(`lib/files-index.js:361`), read eagerly but cached per open through
`ensurePreview` (`lib/files-picker-view.js:694-722`) with a
`Loading preview …` pending notice and a `repaint()` seam; `lib/files-preview.js`
rows carry only `dim`/`border`/`text` cells. The change state comes from
`git diff --name-status -z --no-renames refs/heads/<comparison>...HEAD`
(`lib/files-index.js:76-92`), and NO line-level hunk read exists anywhere in the
package. The picker already holds the comparison name (`detail.comparison`,
`lib/files-picker-view.js:795`).
