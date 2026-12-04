# code-fragments

Feature: the `/files` panel gains line-fragment selection with comments, and the
send payload becomes an ordered per-file listing of paths, ranges and comments.
Branch: `feat/files-code-fragments` · Worktree: `odd-worktree-worktrees/files-code-fragments`

## Specs

S1. The preview pane grows a LEFT margin column that holds the `▏` mark of the
lines a selected fragment covers, the same glyph cell the file list already uses
for a marked row. Today the preview's first column is the line number.
User: "primero en preview faltaria un marge a su izquierda, para agregar las
lineas de delo selecionados como en el listado de files la "|"."

S2. One shortcut moves the focus from the list to the focused file's preview and
lands it on a LINE: the focused line is painted as focused. In that focus the
key bindings are different from the list's, and `↑`/`↓` move the line focus.
User: "Con un atajo cambio focus a la preview del archivo, con focus en linea (se
resalta la linea focus), ahi con flecha arriba/abajo me puedo mover (en este
focus se cambian las keybindign son otras)".

S3. In preview focus, `tab` starts a fragment at the focused line, `↑`/`↓` move
the other end of it, and `tab` again confirms the end line. While the reader
moves, the whole fragment is painted highlighted (the focus look), not just one
line.
User: "con tab empiezo a seleccionar, la linea de inicio del fragmento y avanzo
arriba o abajo y con tab denuevo confirmo linea fin frangmanet (mientras avanzo
se resalta todo fragmento claro, como focus)".

S4. Confirming the range does not finish the job: the panel asks for a comment
for that fragment. Typing it and confirming stores the fragment with its comment,
and the reader can select more fragments until leaving the mode with a shortcut.
A stored fragment is the range plus its comment; nothing is sent at that point.
User: "tras seleccionar no temrina aho sino que me pide un comentario asociado a
ese fragmento de codigo, tras exvribirlo y confirmar se guarda ese fragmento y
comentario yh puedo seguir seleccionado mas fragmento, hasta que salga con
atajo."

S5. A file with at least one stored fragment is marked in the LIST with the same
`▏` cell a fully marked file uses, painted in a DIFFERENT theme role, so the two
kinds of mark are told apart at a glance.
User: "Los file que tiene fragmentos de codigo seleccionados tambien se resaltan
en listado con "|" pero con otro color rol, para disntinguir".

S6. Optional/extra: a shortcut attaches a comment to a whole-file mark. Only a
fully marked file takes one; a fragment is the only way to comment part of a
file.
User: "tambien agrega opcion (aqui si opcional/extra) para los files selecionados
completos (solo completos) porde con un atajo comentarle algo a ese file."

S7. Sending emits ONE ordered listing, one line per file, the file's paths and
comments kept together and ordered by path: a fully marked file with no comment
is its path alone; a fragment renders `path:start-end · comment`; a fully marked
file with a comment renders `path · comment`. The separator is ` · ` (space,
middle dot, space).
User: "Asi luego send manda un listado ordenado de cada file y sus comentrarios,
algo como:

- ~/src/index.ts
- ~/src/auth.ts:172-183 · Falta comprobrar no este ya logeado
- ~/src/auth.ts:200-242 · Falta refactorizar esta funcion, muy extensa
- ~/src/register.ts · Falta refactorizar el archivo

algo asi, ahi en el ejemplo fue un selecionado sin comentario, unos fragemos te
codigo seleccionado y u file selecionado con comentario."

S8. How a stored fragment and its comment are painted is a design decision owned
by the TUI design skill, not by the person: one of a floating block over the
preview, a comment row above or below the fragment, or a side column.
User: "igual usa skill design tui para encaminar el diseno, el como se veran los
fragmentos de codigo seleccionado y su comentario (si se veria como flotante
bloque, como texto tipo comentario arriba o como)."

S9. Everything the reader marks, fragments and comments alike, is EPHEMERAL: it
lives only while the panel is open, closing the panel without sending loses it,
and it is never written to disk or to session state. Only the send carries it
out.
User: "Igual claro esto son temporales, si cierra el files panel sin mandarlo se
pierden, son efimeros, los debe mandar sino se pierden."

S10. The changed-against-main lines the preview marks today lose their
BACKGROUND band. Only the LINE NUMBER is painted, in a theme role, so the band
can never be confused with a selected fragment. A changed line that is also part
of a selected fragment carries the `▏` mark in the left margin, and the fragment
under selection paints its lines as a block.
User: "para que no choque con esto nuevo sacaremos ese color de fondo de la
linea, en su lugar se colorea solo el numero del rol del tema, le numero de la
linea. Asi la linea nueva respecto a main/cambiada se colorea la linea y si
tiene un freagmento de codigo seleccionado aparece a la izquiera el "|", y
durante la seleccion del fragmento se colorea el cuadron, las lineas."

S11. The `▏` a fragment earns in the preview is painted in a DIFFERENT theme role
than the `▏` of a fully marked file, and in the SAME role as the list's mark for a
file that holds fragments (S5).
User: "Igual en preview el color de "|" del fragmento debe ser distinto al de
cuando se seleccionada todo el file, y claro el mismo que sale para "|" el file
que tiene un fragmento seleccionado."

## Decisions

D1 (Jona, this session): the comment is painted as an INLINE row under the
fragment's last line, indented to the code column, prefixed with the fragment's
`▏` (direction A). No floating block, no third column.
D2 (Jona, this session): `→` moves the focus into the preview and `←` brings it
back to the list. `esc` pops one level: comment draft → pending range → preview
focus → panel close.
D3 (Jona, this session): the send emits the ordered listing only when the panel
holds at least one fragment or one comment; a send with whole-file marks alone
keeps today's `@path @path` insertion. Paths keep the `@` reference form.

## Contracts (owner: this document; do not re-invent in a task)

C-A `lib/files-preview.js` `previewRows(preview, options)` grows four options and
keeps every existing one:

- `fragments`: `[{ start, end, comment? }]`, 1-based inclusive lines already
  stored for this file.
- `focus`: `{ line, selection?, keepVisible }` — `line` is the focused 1-based
  line; `selection` is `{ from, to }` while a range is being chosen (either order,
  normalized here); `keepVisible` asks the window to scroll the focus into view.
- `draftComment`: `{ after, text }` — the comment being typed, painted after line
  `after`.
- `lineTotal`: not passed; the module owns it.

Painted shapes it answers, all inside the existing box:

- ONE mark column between the box's left border and the line-number gutter, one
  cell wide, always present so marking never moves the code (S1). A line covered
  by a stored fragment or by the range being chosen paints `▏` there in
  `FRAGMENT_MARK_ROLE`; every other line paints a space.
- A changed-against-main line keeps NO background: only its line-number cell
  changes role, to `ADDED_LINE_ROLE` (S10). No cell of the pane carries `bg` for
  the diff any more.
- The focused line and every line of the range being chosen carry
  `bg: 'selectedBg'` on all their cells, the same band every focused row of this
  repo already wears (S2, S3).
- Each stored fragment with a comment paints one or more rows AFTER its last
  line, indented to the code column: a `▏` in `FRAGMENT_MARK_ROLE`, a space, then
  the comment wrapped and painted `muted`; the row stays inside the pane's width
  (S8 D1). `draftComment` paints the same shape with the text in `text` and a
  trailing `^` caret.
- The exported roles: `FRAGMENT_MARK_ROLE = 'customMessageLabel'` (the fragment
  mark, in the preview and in the list — S5/S11) and `ADDED_LINE_ROLE = the role
  the edit card paints an addition with` (S10).
- `maxScroll` counts the comment rows, so the last page is still full.

C-B `lib/files-picker-view.js` owns four new pieces of state: `focus`
(`'list'`/`'preview'`), `lineFocus` (1-based), `pending` (`{ from, to }` while
choosing) and `notes` (`Map<path, { ranges: [{ start, end, comment }], whole? }>`).
It passes C-A's options to `previewRows` and never paints a code row itself.

C-C `onInsert` receives ONE object: `{ paths, notes }` where `paths` is today's
array (S7's file set) and `notes` is `[{ path, start?, end?, comment? }]`, empty
when the panel holds no fragment and no comment. The view builds `notes` from
`notes` sorted by list order then ascending range; `lib/files-insert.js` formats
it. A note with `start`/`end` is a fragment; a note with no range is a whole
file comment.

C-D `lib/files-insert.js` gains `formatFileNotes(paths, notes, scope)`:
`path` order as given, each file's own lines ascending, one `- ` per line, the
reference in today's `@` form, a fragment appending `:start-end`, and ` · text`
appending a comment.

## Tasks

| ID | Spec | Route | Surface | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S8, S10, S11 | worker | `lib/files-preview.js`, `tools/files-preview.test.js`, `tools/files-picker-view.test.js` (geometry-only repairs) | this commit feat(files-preview): mark fragments in a margin and colour the changed line's number |
| T2 | S2, S3, S4, S5, S11 (A) + S6, S7 (B) | worker | `lib/files-picker-view.js`, `lib/files-preview.js`, `tools/files-picker-view.test.js`, `tools/files-preview.test.js` | `7158c34` feat(files): select code fragments in the preview and comment them · `0d785be` feat(files): send the panel's fragments as one ordered listing |
| T3 | S7 | worker | `lib/files-insert.js`, `tools/files-insert.test.js` | `457aa78` feat(files): format a send with fragments as one ordered listing |
| T3b | S7, D3 | worker (T2 slice B) | `extensions/odd-worktree-tools.ts`, `tools/files-command.test.js` | `0d785be` |
| T4 | S9 | parent | checked in T2's diff and its ephemerality test | in `7158c34` |
| T5 | docs | worker | `docs/reference.md`, `docs/codebase/code-map.md`, `docs/codebase/mental-model.md`, `docs/codebase/invariants.md` | docs(files): record code fragments, the preview focus and the listing |

### Evidence

- Focused suites, final: `node --test tools/files-picker-view.test.js
  tools/files-preview.test.js tools/files-command.test.js
  tools/files-insert.test.js` — 214 tests, 214 pass, 0 fail.
- Full suite in this worktree, final: `npm test` — 4752 tests, 4746 pass, 0 fail,
  5 skipped, 1 todo.
- Baseline, primary `main` checkout at `4febbfe`, before this branch: 4698 tests,
  4690 pass, 2 fail (`S9 (T10)` and `S3 session_shutdown`, both environment
  suites), 5 skipped, 1 todo. The worktree run has no new failure and one fewer.
- Shell API gate: `npm run test:shell-api` — 893 tests, 892 pass, 0 fail,
  1 skipped.
- Visual proof (real view mounted with a TokyoNight theme, frame rendered to ANSI
  and screenshotted through `aha` + headless chromium, scratch at
  `/tmp/files-frame.js`): `/tmp/f1.png` a stored fragment 3-6 with its inline
  comment at 150x40, `/tmp/f2.png` the same range while its comment is typed with
  the caret and the `enter save · esc cancel` legend, `/tmp/f3.png` a whole-file
  note above line 1 of `README.md`, `/tmp/f4.png` the narrow 80x24 case. All four
  match direction A; the 80-column one wraps the code and keeps the mark column,
  the gutter, the comment row and the legend legible.
- One copy fix after the docs slice (`0f2e062`): the info row read `· 1 notes`.
- Not covered: no run in a real terminal inside Gentle Shell; the key chords
  (`→`, `←`, `ctrl+n`) are proven by the injected matcher and the raw-sequence
  map, not by a physical keyboard.

## Log

L1 (user, verbatim):

[Image#1] quiero agregar una nueva opcio a files que sera seleccionar fragmentos
de codigo en vez de todo el archivo.

priemero en preview faltaria un marge a su izquierda, para agregar las lineas de
delo selecionados como en el listado de files la "|". Con un atajo cambio focus
a la preview del archivo, con focus en linea (se resalta la linea focus), ahi
con flecha arriba/abajo me puedo mover (en este focus se cambian las keybindign
son otras), con tab empiezo a seleccionar, la linea de inicio del fragmento y
avanzo arriba o abajo y con tab denuevo confirmo linea fin frangmanet (mientras
avanzo se resalta todo fragmento claro, como focus), y lo ya selecionado que con
el "|" ademas tras seleccionar no temrina aho sino que me pide un comentario
asociado a ese fragmento de codigo, tras exvribirlo y confirmar se guarda ese
fragmento y comentario yh puedo seguir seleccionado mas fragmento, hasta que
salga con atajo. Los file que tiene fragmentos de codigo seleccionados tambien
se resaltan en listado con "|" pero con otro color rol, para disntinguir, tambien
agrega opcion (aqui si opcional/extra) para los files selecionados completos
(solo completos) porde con un atajo comentarle algo a ese file.

Asi luego send manda un listado ordenado de cada file y sus comentrarios, algo
como:

- ~/src/index.ts
- ~/src/auth.ts:172-183 · Falta comprobrar no este ya logeado
- ~/src/auth.ts:200-242 · Falta refactorizar esta funcion, muy extensa
- ~/src/register.ts · Falta refactorizar el archivo

algo asi, ahi en el ejemplo fue un selecionado sin comentario, unos fragemos te
codigo seleccionado y u file selecionado con comentario.

igual usa skill design tui para encaminar el diseno, el como se veran los
fragmentos de codigo seleccionado y su comentario (si se veria como flotante
bloque, como texto tipo comentario arriba o como).

Igual claro esto son temporales, si cierra el files panel sin mandarlo se
pierden, son efimeros, los debe mandar sino se pierden.

Igual habiamos agregado hace poco que se viera las lineas modificadas respecto a
main, que fuera como edit y se viera la linea el fondo coloreado, para que no
choque con esto nuevo sacaremos ese color de fondo de la linea, en su lugar se
colorea solo el numero del rol del tema, le numero de la linea. Asi la linea
nueva respecto a main/cambiada se colorea la linea y si tiene un freagmento de
codigo seleccionado aparece a la izquiera el "|", y durante la seleccion del
fragmento se colorea el cuadron, las lineas. Igual en preview el color de "|" del
fragmento debe ser distinto al de cuando se seleccionada todo el file, y claro el
mismo que sale para "|" el file que tiene un fragmento seleccionado.

L2 (Jona, answered in this session's decision form, verbatim options):

1. "A · Filas de comentario abajo del fragmento (recomendado)" — the comment
   paints inline under the fragment's last line, indented to the code column,
   with the fragment's `▏`.
2. "→ entra, ← vuelve (recomendado)" — arrows move the focus between the panes;
   `esc` pops one level and never closes the panel from the preview.
3. "Listado solo si hay notas (recomendado)" — a send with notes emits the
   ordered listing, a send without them keeps today's `@path` insertion, and the
   paths keep their `@` form.
