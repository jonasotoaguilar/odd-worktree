# files-tasks-polish

Feature: the `/files` panel's hints, its send counter, its fragment deselect
confirmation and the fragment colour it paints, plus two corrections on the Tasks
board — the `cancel` label and a description editor whose arrows move the caret.
Branch: `feat/files-tasks-polish` · Worktree: `odd-worktree-worktrees/files-tasks-polish`

## Specs

S1. The `/files` list footer reads `→ preview` as its SECOND hint, right after
`↑/↓ move`, and the rest of the hints are ordered so the key that changes what the
list shows comes before the keys that act on a row, which come before the send and
the exit.
User: "preview deberia ser el segundo a la derecha de move, piensa bien en el orden
a mostrar de las keybindings"

S2. The info row's parenthesised counter is the number of files the send carries —
every file with a whole-file selection OR at least one stored fragment, counted
once each.
User: "el contrador debe ser el total de archivos a mandar ya sea una parte o
completo ahi seria 5 no 3."

S3. `tab` on the row of a file whose marks are fragments alone asks before it
drops them, and a refused confirmation keeps every fragment and its comment. `tab`
on a fully selected file's row deselects it with NO confirmation.
User: "para deseleccionarlo completo es tab en su file pero pide confirmacion. Si es
seleccionado file completo ahi no pide confirmacion es solo para deselecionar uno de
fragmentos de codigo, confirma que deseleccionda todos esos fragementos o no."

S4. The comment box around a fragment's comment wears the FRAGMENT role on its
whole border — the role the `▏` mark uses — never the light border role. And a line
covered by a stored fragment is painted the way an edit's diff is painted: its
whole row carries that same fragment role as a background, so a fragment is read as
a block, not as one coloured mark cell.
User: "lo otros, lo comentarios, el borde/caja esta perfecto pero el color no, todo
el borde debe tener el color rol de los fragmentos de codigo, el que usa "|", ademas
para el caso de los fragmentos mejor que no sea solo el "|" de color sino que sea
tipo el diff de edit, que el fondo de esa linea sea de color tambien, en este caso el
mismo color rol que el de | de fondo para esas lineas, asi se notas mas facil."

S5. With the focus inside a stored fragment the preview footer names `c comment`,
because that key opens the comment for editing there, and it is named only there.
User: "falta el atajo para modificar comentario ahi estoy focus en un fragmetno y no
sale abajo ninguna keybindid para el "comment" qeu es para cambiar focus al comentario
y poder modificarlo y confirmar o cancelar esa modificarcion. De hecho probe y
funciona, la tecla "c" pero falto ponerlo abajo en keybinding, ese atajo sale con
focus en fragmento codigo. Como funciona acualmente ya es perefecto solo agregar
atajo abajo dinamico."

S6. A line the comparison added to the file wears a `+` immediately left of its
line number, in the same added role that colours the number, so a marked line reads
`▏ +42`.
User: "para las lineas cambiadas respecto a main, actualmente solo colorea el numero
de linea, agregale que ademas a la izquierda de dicho numoro del mismo color salga
simbolo "+", para que se distinga mejor. Se veria si ademas esta selecionado como "
| +42 codigo de esta linea". El icono pegado al numero."

S7. `enter` sends the files that are selected and nothing else: a file that merely
holds the list focus is never added to the send.
User: "Cambia como funcion enter, enter manda solo los seleccionados, no incluye el
que tiene focus, solo manda selecionados en files."

S8. The Tasks board's action key reads `cancel`, not `stop`, wherever the board
names it.
User: "en tasks cambia nombre de atako stop a "cancel""

S9. In create/edit task the description is a text the arrows walk like an editor:
`↑`/`↓` move the caret line by line inside it, so text can be inserted in the
middle, instead of being swallowed by field switching. And the four-section
template keeps a blank line between its sections.
User: "en crear/editar task deberia ser como ide o notas, osea que que pueda moverme
el focus con las flechas, ahi en descripcion por ejeplo flecha hacia arriba deberia
dejarme subir para cambiar el focus acttual o donde estoy posicionado para escribir
entre medio, pero no me deja. Igual la template que trae esas 4 secciones de create
task, debe tener un espacio entre ellas, una linea en blanco."

S10. The band a stored fragment paints is a token the host theme resolves in its
BACKGROUND slot (`customMessageBg`, the background sibling of the `▏` mark's
`customMessageLabel`), and a theme that cannot paint it leaves the row plain
instead of throwing. The mark and the comment box keep `customMessageLabel`,
which is a FOREGROUND role.
Source: the platform, observed — `theme.bg('customMessageLabel', 'X')` throws
`Unknown theme color: customMessageLabel` on every Pi 1.8.0 theme, so S4's band
painted nothing on a real theme; the same rule is recorded for the `edit` card in
`odd/tasks/diff-band-background.md` S2.

## Tasks

T1 · S1, S2, S3, S5, S7 · worker · commit `feat(files): order the footer, count every sent file and confirm a fragment drop`
  The LIST side: `FOOTER_ENTRIES`'s order, the info row's counter, the
  fragments-only `tab` confirmation, the `c comment` hint inside a stored
  fragment, and an `enter` that carries the selection alone.
  Files: `lib/files-picker-view.js`, `tools/files-picker-view.test.js`.

T2 · S4, S6 · worker · commit `feat(files): paint a fragment as a block and mark an added line`
  The PREVIEW side: the comment box's border and every row a stored fragment
  covers in `FRAGMENT_MARK_ROLE`, and the `+` cell immediately left of an added
  line's number in `ADDED_LINE_ROLE`.
  Files: `lib/files-preview.js`, `tools/files-preview.test.js`.

T3 · S8, S9 · worker · commit `fix(tasks): rename stop to cancel and let the arrows walk the text`
  `MOVE_WORDS.backlog` reads `cancel`, the description editor gains a caret the
  arrows move inside it, and the four template sections are separated by a blank
  line.
  Files: `lib/tasks-view.js`, `tools/tasks-view.test.js`.

T4 · S1-S9 · parent · commit `docs: record the files and tasks polish`
  `docs/reference.md` and any comment that states the old behaviour. Focused
  suites, the whole `node --test tools/*.test.js`, `tools/files-command.test.js`
  for the send path, then the work-unit commits above.

T5 · S4, S10 · worker · commit `fix(files): band a fragment row with a role the theme can paint`
  The band's role becomes `customMessageBg`, `paintCell` never throws on a theme
  that cannot answer, and both suites pin the background-slot rule and its
  fallback.
  Files: `lib/files-preview.js`, `lib/files-picker-view.js`,
  `tools/files-preview.test.js`, `tools/files-picker-view.test.js`.

T6 · S1-S10 · parent · commit `docs: record the fragment band's role`
  `docs/reference.md`'s margin paragraph and this document.

## Log

L1. User, verbatim (with five screenshots of the two panels):

"detalles en file, [Image#1] preview deberia ser el segundo a la derecha de move,
piensa bien en el orden a mostrar de las keybindings

[Image#2] el contrador debe ser el total de archivos a mandar ya sea una parte o
completo ahi seria 5 no 3.

En el caso de los que files selecionados con fragmentos de codigos, para
deseleccionarlo completo es tab en su file pero pide confirmacion. Si es selecionado
file completo ahi no pide confirmacion es solo para deselecionar uno de fragmentos de
codigo, confirma que deseleccionda todos esos fragementos o no.

[Image#3] lo otros, lo comentarios, el borde/caja esta perfecto pero el color no,
todo el borde debe tener el color rol de los fragmentos de codigo, el que usa "|",
ademas para el caso de los fragmentos mejor que no sea solo el "|" de color sino que
sea tipo el diff de edit, que el fondo de esa linea sea de color tambien, en este
caso el mismo color rol que el de | de fondo para esas lineas, asi se notas mas
facil.

[Image#4] falta el atajo para modificar comentario ahi estoy focus en un fragmetno y
no sale abajo ninguna keybindid para el "comment" qeu es para cambiar focus al
comentario y poder modificarlo y confirmar o cancelar esa modificarcion. De hecho
probe y funciona, la tecla "c" pero falto ponerlo abajo en keybinding, ese atajo sale
con focus en fragmento codigo. Como funciona acualmente ya es perefecto solo agregar
atajo abajo dinamico.

Y para las lineas cambiadas respecto a main, actualmente solo colorea el numero de
linea, agregale que ademas a la izquierda de dicho numoro del mismo color salga
simbolo "+", para que se distinga mejor. Se veria si ademas esta selecionado como "
| +42 codigo de esta linea". El icono pegado al numero.

Cambia como funcion enter, enter manda solo los seleccionados, no incluye el que
tiene focus, solo manda selecionados en files.

esto es aparte pero en tasks cambia nombre de atako stop a "cancel" [Image#5] y en
crear/editar task [Image#6] deberia ser como ide o notas, osea que que pueda moverme
el focus con las flechas, ahi en descripcion por ejeplo flecha hacia arriba deberia
dejarme subir para cambiar el focus acttual o donde estoy posicionado para escribir
entre medio, pero no me deja. Igual la template que trae esas 4 secciones de create
task, debe tener un espacio entre ellas, una linea en blanco."

L2. The five screenshots, transcribed as the state the specs name:

- Image 1, the list footer: `↑/↓ move · tab select · ctrl+j/k scroll · ctrl+o order
  · ctrl+u clear · ctrl+e edit · → preview · enter insert · esc close`.
- Image 2, the info row of a five-file selection: `512/512 (3) · 2 notes`, with
  `CODEOWNERS`, `config.yml` and `release.yml` marked fragments and
  `PULL_REQUEST_TEMPLATE.md` and `.gitignore` fully selected — five files to send,
  three counted.
- Image 3, a fragment's comment box: rounded box, light border, `sfaf` inside.
- Image 4, the preview footer with the focus on a fragment: `↑/↓ line · tab
  deselect · esc back`, with no `c` named.
- Image 5, the tasks footer: `←/→ column · enter detail · s stop · f done · d
  delete · esc close`.
- Image 6, the create panel: `# Problem Statement`, `# Proposed Solution`,
  `# Alternatives Considered`, `# Additional Context` on consecutive rows, and the
  footer `tab field · enter newline · ctrl+s save · alt+c clear · alt+i issue · esc
  cancel`.

L3. The previous round's document, `odd/tasks/files-fragments-selection.md`, is the
base this one corrects: it landed the fragment delete confirmation inside the
PREVIEW focus (S5 there) and the whole-file `tab` deselect, and it is where the
comment box's light border came from. This round moves the confirmation to the LIST
row for a fragments-only file and repaints both the box and the covered rows.

L4. Decisions taken while implementing:

- S7 read literally: with nothing selected `enter` sends nothing, and the list
  footer stops naming `enter insert` there, because this repo never names a key
  that does nothing.
- S4's row background yields to the focused line's `selectedBg` and to the range
  being chosen: the focus is never ambiguous, and the fragment block is what shows
  outside it.
- S6 keeps the gutter a fixed width: one always-present cell sits between the mark
  column and the number, painted `+` only on a line the comparison added, so a
  marked line never shifts the code to its right.
- S3's question is painted where the panel already paints a confirmation — the
  preview's confirm row — while the list footer carries `enter deselect` /
  `esc cancel`, the same one-row rule the fragment delete uses. Its wording is
  `deselect all N fragment(s) of <path>`.
- S6's `+` is GLUED to the number, so a marked added line reads `▏+42`: the user
  asked for "el icono pegado al numero", and the mark column has never carried a
  separator, which adding one would have to give every row of the pane.
- S2's counter and the send are one set: `selection` ∪ every `notes` key. A file
  whose only note is a whole-file comment still travels after its Tab mark goes, so
  counting fragments alone would have made the counter disagree with the payload.
- S9's arrows walk LOGICAL lines, not wrapped rows: the description is the text the
  person typed, so a line's own two ends are where the caret stops.

L6. Evidence, observed in this worktree:

- `tools/files-picker-view.test.js` 158/158, `tools/files-preview.test.js` 63/63,
  `tools/files-command.test.js` 22/22, `tools/tasks-view.test.js` 184/184,
  `tools/tasks-panel.test.js` + `tools/tasks-hardening.test.js` 88/88.
- The whole suite, run by the parent: `EXIT=0`, 4863 tests, 4857 pass, 0 fail,
  5 skipped, 1 todo. The todo is the pre-existing `D22 merge` case in
  `tools/prs-t15-independent.test.js`, which THIS Node prints diagnostics for while
  counting it as `todo`; it fails on `main` too, so it is not this round's.
- Both workers ran their suites with `env -u GENTLE_PI_AGENTS_CHILD`, because a
  subagent carries that variable and the guard/identity suites switch off under it.
- `tools/files-command.test.js` needed its two end-to-end send steps to mark the row
  with `tab` before `enter`: that is S7's own consequence, and the parent made the
  edit so no writer's surface had to be widened.
- The 27 stale preview-paint assertions in `tools/files-picker-view.test.js` were
  reconciled only AFTER `lib/files-preview.js` was final, each one checked against
  the S4/S6 rules rather than copied from the output.
- Commits: `c8f7fd2 feat(files): order the list footer and paint a fragment as a
  block` and `807c455 feat(tasks): rename the return to cancel and walk the
  description`, then this document's own docs commit.
- Slice boundary: 1,908 authored changed lines across the two code commits, past
  the ~400-line slice. The files panel is ONE unit (the pane's paint and the list's
  expectations are the same change), the board is another, and the delivery shape is
  one pull request whose review order is the commit order.

L7. Release preparation found S4 shipped with the wrong kind of role, and fixes it
before the tag. Evidence, observed by the parent with a probe against the host's own
theme (`dark` of Pi 1.8.0): `theme.bg('customMessageLabel', 'X')` throws
`Unknown theme color: customMessageLabel`, while `customMessageBg`,
`selectedBg`, `searchMatchBg` and the `tool*Bg` family answer a real background.
`guardedTheme()` in `lib/files-picker-view.js` swallowed that throw, so the panel did
the worse thing: it painted NO band, silently, on every real theme, and only the
suites' paint-anything fake theme made the tests green. S10 is added for it, the
band becomes `customMessageBg` (the `▏` mark's background sibling, so band and mark
still read as one colour family, which is what the user asked for), `paintCell`
never throws, and the two suites now model the host's real `bg` answer.

L8. Delivery, decided by the user: `feat/files-tasks-polish` lands as ONE pull
request. The repository's own `pr-check` declines the asset's 400-line gate and its
history ships features of this size (1,500 lines for `files-fragments-selection`), so
the overage is the destination's policy, not an exception request.
