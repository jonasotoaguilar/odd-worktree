# files-fragments-selection

Feature: the `/files` preview's fragment selection gets the row colour it already
sends, one `tab` that selects and deselects, fragments that never nest, a comment
that can be edited, and a `ctrl+n` note key named only where it does something.
Branch: `feat/files-fragments-selection` · Worktree: `odd-worktree-worktrees/files-fragments-selection`

## Specs

S1. A file whose marks are FRAGMENTS alone paints its whole LIST row in the
fragment role — the name and the path, not only the `▏` cell — the way a fully
selected file paints its row today.
User: "el primero es el color de "|" cuando se selecciona fragmentos en vez de el
file, ahi no solo debe colorear el | sino tambien el file, como cuando
seleccionas el file completo."

S2. A file that was fully selected and then takes its first fragment switches its
row colour to the fragment role on that same paint. The send payload already
carries the fragment alone; only the colour is wrong.
User: "cuando selecciono el archivo competo luego me deja seleccioanr fragmentos,
pero queda como archivo completo el color, ahi ya deberia cambiara/ctualizar color
al de fragmetos" · "el prompt ya lo manda bien, manda solo el fragmeto, o sea, ya
pasa de file completo a fragmentos, falta arreglar que cambie su color."

S3. `tab` with the line focus INSIDE a stored fragment deselects that fragment: it
removes the range and its comment. The footer legend names `tab deselect` there and
`tab select` everywhere else, so the key always states the action it has now.
User: "falta opcio para desceleccionar fragmento, puede ser el mismo tab, si hago
tab dentro de un fragmento de deselecciona/elimina fragmento comentado, igual debe
actualizar keybinding si estoy focus en fragmento tab sale deselect o algo asi, y
fueara de fragmento ahi sale el normal de select."

S4. While the end line of a new fragment is being chosen (after the first `tab`),
the focus never enters a stored fragment: with a stored fragment on lines 7-10 and
the start on line 4, the end line stops at 6.
User: "si mientra escogo el fragmento, o sea tras el primer tab, no me debe dejar
mover a dentro de otro fragmento, por ejemplo si empiezo en la linea 4 y en la
linea 7 al 10 hay un fragmento me deja moverme hasta la linea 6 entonces."

S5. `tab` with the line focus inside a stored fragment ASKS before it deletes it,
and a cancel keeps the fragment and its comment.
User: "si pe pongo focus en 7 a 10 tab eliminar el fragmento (eliminar pide
confirmacion)."

S6. `c` with the line focus inside a stored fragment edits that fragment's
comment, and a comment that is empty or holds only spaces is refused: it is never
stored, and the fragment keeps the comment it had.
User: "Tambien en focus fragmento con una tecla como c puedo modificar el
comentario. (no aceptar comentarios vacios, o sea, sin caracteres vacios / solo
espacios)."

S7. The `ctrl+n` whole-file note key is named in the footer only when the focused
row is a fully selected file. A fragments-only file never offers it, because its
fragments carry their own comments.
User: "el ctrln+n para ntoe debe salir solo si el focus es un file que esta select
porque a los no select no hace nada, y solo si es un file completo seleccioado
eprmtie, n odeja comentar ls selecionados de fragmentos, esos tienen comentarios
dentro."

S8. A fully selected file may become a fragments selection, and the reverse holds
too: `tab` on a fragments-only file's row removes every fragment it holds, which
deselects the file.
User: "un file seleccionado entero puede pasar a un seleecionado solo fragmentos,
pero un seleccionado solo fragmentos, al darle tab a el a su file completo ahi se
desleccionado o sea se borran todos los fragmentos selecionados."

S9. On a fully selected file row the `tab` legend reads `deselect`, never
`select`.
User: "Igual en files si estoy en un file select completo el tab keybinding debe
salir deseelct o algo asi, no select."

S10. S3 and S4 together keep fragments from combining or nesting: no fragment is
ever created inside another, and no two stored fragments overlap or touch.
User: "COn esto ademas no deja combinar fragmento o subfragmentos."

S11. A file holds ONE selection mode at a time: either the whole file, with at
most its own one comment, or fragments with their comments. Taking a fragment
drops the whole-file note and its comment, and a whole-file comment is never
offered to a fragment-holding file.
User: "no puede tener comentario gobal (archivo entero) y aparte pr fragementos
es uno de los 2 o al archivos o por fragmentos. son 2 opciones de select que
tiene."

S12. A fragment's comment paints as a BLOCK of its own, not as one more code
row: its body sits inside a box with rounded corners and a LIGHT border role,
wraps over as many rows as the text needs inside that box, and is capped so a
very long comment cannot swallow the pane - the box takes at most four rows and
elides the remainder. The draft refuses characters past the cap. Where a box
cannot be drawn the row falls back to a `|` at each end of the comment text.
User: "como que se vean encerradi en un recuaro borde cicular (igual si es largo
peude ocupar mas de una linea, pero ponle un limite de caracteres), si no es
posible pone un | al incio y final, se distingume muy poco del resto, igual
bordes del color claro"

S13. A comment reads as prose and never as code: its whole body is italic, which
is what tells it apart from the highlighted source around it.
User: "en files los comentariso para distinguir mas igua que este todo en cursiva,
o se pienso que seria mejor."


## Tasks

T1 · S1, S2, S7, S8, S9 · worker · commit `feat(files): paint and toggle the fragment-only row in the list`
  The LIST side. A file whose only marks are fragments paints its whole row —
  marker cell, name and path — in `FRAGMENT_MARK_ROLE`, and it switches to that
  role on the same frame its first fragment replaces a whole-file mark (`tab` on a
  fragments-only row removes every fragment it holds, which deselects the file; a
  fully selected row keeps deselecting). The footer reads `tab deselect` on a
  selected row and `tab select` on an unselected one, and `ctrl+n note` is named
  only while the focused row is a fully selected file.
  Files: `lib/files-picker-view.js`, `tools/files-picker-view.test.js`.

T2 · S3, S4, S5, S6, S10 · worker · commit `feat(files): deselect, edit and never nest a stored fragment`
  The PREVIEW side. `tab` with the line focus inside a stored fragment asks once
  and, on `enter`, removes the range and its comment (`esc` keeps both); the
  footer names `tab deselect` inside a fragment, `tab select` outside, and
  `enter delete` / `esc cancel` while the confirmation holds the keyboard. While
  the end line of a new fragment is being chosen the focus stops on the line before
  a neighbouring fragment instead of entering it, so no fragment is ever created
  inside, on top of or across another. `c` with the line focus inside a stored
  fragment opens its comment for editing, and a comment that trims to nothing is
  refused: nothing is stored and the fragment keeps the comment it had.
  Files: `lib/files-picker-view.js`, `lib/files-preview.js`,
  `tools/files-picker-view.test.js`, `tools/files-preview.test.js`.

T4 · S11 · worker · commit `fix(files): keep one selection mode per file`
  Committing a file's first fragment removes its whole-file note with the
  comment it carried, so a file is never both; taking the whole file keeps
  clearing that file's fragments, and the whole-file note key is never offered
  to a fragments-only file.
  Files: `lib/files-picker-view.js`, `tools/files-picker-view.test.js`.

T5 · S12, S13 · worker · commit `feat(files): draw a fragment comment as its own block`
  The comment block paints inside a rounded box in a light border role, its body
  italic and wrapped, capped at four rows with an ellipsis, and the draft refuses
  characters past the cap. Read the TUI design skill named in this handoff before
  choosing the geometry, and keep the `|`-at-each-end fallback for a frame too
  narrow to hold a box.
  Files: `lib/files-preview.js`, `lib/files-picker-view.js`,
  `tools/files-preview.test.js`, `tools/files-picker-view.test.js`.

T6 · S1-S13 · parent · commit `docs: record the fragment selection rules`
  Focused suites, the full `node --test tools/*.test.js`, and `docs/reference.md`
  and the panel's own comments where they state the old behaviour.

## Log

L1. User, verbatim:

"detalles en files panel, el primero es el color de "|" cuando se selecciona
fragmentos en vez de el file, ahi no solo debe colorear el | sino tambien el file,
como cuando seleccionas el file completo.

cuando selecciono el archivo competo luego me deja seleccioanr fragmentos, pero
queda como archivo completo el color, ahi ya deberia cambiara/ctualizar color al de
fragmetos. el prompt ya lo manda bien, manda solo el fragmeto, o sea, ya pasa de
file completo a fragmentos, falta arreglar que cambie su color.

falta opcio para desceleccionar fragmento, puede ser el mismo tab, si hago tab
dentro de un fragmento de deselecciona/elimina fragmento comentado, igual debe
actualizar keybinding si estoy focus en fragmento tab sale deselect o algo asi, y
fuera de fragmento ahi sale el normal de select. COn esto ademas no deja combinar
fragmento o subfragmentos. Igual si mientra escogo el fragmento, o sea tras el
primer tab, no me debe dejar mover a dentro de otro fragmento, por ejemplo si
empiezo en la linea 4 y en la linea 7 al 10 hay un fragmento me deja moverme hasta
la linea 6 entonces. Y si pe pongo focus en 7 a 10 tab eliminar el fragmento
(eliminar pide confirmacion). Tambien en focus fragmento con una tecla como c puedo
modificar el comentario. (no aceptar comentarios vacios, o sea, sin caracteres
vacios / solo espacios).

el ctrln+n para ntoe debe salir solo si el focus es un file que esta select porque
a los no select no hace nada, y solo si es un file completo seleccioado eprmtie, n
odeja comentar ls selecionados de fragmentos, esos tienen comentarios dentro.

igual como dije un file seleccionado entero puede pasar a un seleecionado solo
fragmentos, pero un seleccionado solo fragmentos, al darle tab a el a su file
completo ahi se desleccionado o sea se borran todos los fragmentos selecionados.

Igual en files si estoy en un file select completo el tab keybinding debe salir
deseelct o algo asi, no select."

L2. The `/issues` and `/prs` half of the same message is tracked apart, in
`odd/tasks/panels-enter-confirm.md`, so each PR reviews one behaviour area.

L3. Decisions taken while implementing:

- The fragment role is the whole row's role when a file holds fragments only:
  marker, name and the trailing path, which is what "no solo debe colorear el |
  sino tambien el file" asks for.
- A file's first fragment drops its whole-file mark, so the row is fragments-only
  from that paint on; a whole-file COMMENT taken earlier survives, because a
  comment is not a fragment.
- The delete confirmation lives in the preview focus's own footer row
  (`enter delete` / `esc cancel`), the same one-row rule `/issues` and `/prs`
  use, so the pane keeps saying what will happen and the footer says how.
- A comment that trims to nothing is refused for a new fragment and for an
  edited one alike; the existing text is kept, never replaced by blanks.

L4. User, verbatim, as the round's second message:

"en files los comentariso para distinguir mas igua que este todo en cursiva, o se
pienso que seria mejor. y com odije no puede tener comentario gobal (archivo
entero) y aparte pr fragementos es uno de los 2 o al archivos o por fragmentos.
son 2 opciones de select que tiene. igual si es posible distringuir mas los
comentacios como que se vean encerradi en un recuaro borde cicular (igual si es
largo peude ocupar mas de una linea, pero ponle un limite de caracteres), si no
es posible pone un | al incio y final, se distingume muy poco del resto, igual
bordes del color claro"

L5. Decisions taken from L4:

- S11 SUPERSEDES the earlier "a whole-file comment survives its first fragment"
  reading of S8: the two modes are exclusive, so the fragment commit drops the
  whole-file note. The stored shape stays one note per file, which is what makes
  the exclusivity structural rather than a rule checked in two places.
- The comment block is capped at four painted rows and 240 typed characters; both
  numbers are the panel's own and are asserted by its tests.
- The box is drawn with the frame glyphs the package already owns, in a light
  theme role, and the `|`-at-each-end form exists only for a pane too narrow for a
  box, never as a second visual language.

L6. Evidence, all observed in this worktree:

- T1 and T2 landed as `64a12d8 feat(files): select fragments, deselect them and
  edit their comment`; focused suites read 143 picker and 47 preview tests, and
  the whole suite read 4781 tests / 4775 pass / 0 fail / 5 skipped / 1 todo.
- T4 landed inside `95777e3`, with its own focused suite at 145 picker tests.
- T5 landed as `95777e3 feat(files): draw a fragment comment as its own block`;
  focused suites read 152 picker and 51 preview tests, and the whole suite reads
  4794 tests / 4788 pass / 0 fail / 5 skipped / 1 todo.
- Every suite runs with `env -u GENTLE_PI_AGENTS_CHILD`, because a subagent
  process carries that variable and the guard and identity suites switch off
  under it; the writers reported those 16 failures and reproduced them at the
  base commit, which is the same environmental fact the panels round recorded.
- The one composition test outside the writer's surfaces,
  `tools/files-command.test.js`, asserted the superseded `▏ <text>` comment row;
  the parent retargeted that line to the block and re-ran the suite above.
- Slice boundary: this feature is three commits over ~1,500 authored changed
  lines (839 for T1+T2, 689 for T4+T5, docs last), which is past the ~400-line
  review slice. The delivery shape is therefore one pull request whose review
  order is the commit order, and the next behaviour change starts its own ODD.
